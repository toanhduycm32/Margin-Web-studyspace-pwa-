import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { AppError, ModelOutputExhausted } from "./errors";

export type CheckpointValue = { content: string; model?: string; exhausted?: true };
export type CheckpointStore = {
  read(key: string): Promise<CheckpointValue | null>;
  write(key: string, value: CheckpointValue): Promise<void>;
};
// Bump when a reviewer-only repair must reopen an exhausted section. Accepted
// signed maps remain outside inference recovery and do not need a global rule bump.
export const GENERATION_RECOVERY_REVISION = "2026-11-28-medical-review-2";
type Context = { reviewOnly: boolean; guardDispatch: boolean; store: CheckpointStore; generated: number; round: number;
  policyRevision: string; policy?: string; legacyRound?: number };
const context = new AsyncLocalStorage<Context>();

// Only parallel chapter readings can join. Scope includes the authorized
// subject, operation and exact reading dependencies. Never join item reviews.
// Each caller still saves the response under its own policy/round and signature.
const readingScope = new AsyncLocalStorage<{ scope: string; signal?: AbortSignal }>();
const readingFlights = new Map<string, Promise<CheckpointValue>>();
export function withSharedReading<T>(scope: string, signal: AbortSignal | undefined, work: () => Promise<T>) {
  return readingScope.run({ scope, signal }, work);
}

async function generateOnce(key: string, generate: () => Promise<CheckpointValue>) {
  const reading = readingScope.getStore();
  if (!reading) return generate();
  const { scope, signal } = reading;
  const address = JSON.stringify([scope, key]);
  const cancelled = () => new AppError(499, "Đã dừng đối chiếu chương.");
  if (signal?.aborted) throw cancelled();
  const existing = readingFlights.get(address);
  if (!existing) {
    const pending = Promise.resolve().then(generate);
    readingFlights.set(address, pending);
    try { return await pending; }
    finally { readingFlights.delete(address); }
  }
  console.info("ai_reading_joined", { shared: true });
  if (!signal) return existing;
  return new Promise<CheckpointValue>((resolve, reject) => {
    const abort = () => reject(cancelled());
    signal.addEventListener("abort", abort, { once: true });
    existing.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

// Internal control flow: the completed draft/review has already been saved.
// Never send this as a failed model response or consume another inference quota.
export class GenerationContinuation extends AppError {
  constructor() { super(202, "Đã lưu bước xử lý; đang tiếp tục kiểm tra nội dung."); }
}

// Read-only eligibility probe for new work grouping. An exact saved standalone
// draft, or its failed-round history, retains ownership of the original path.
// This must not manufacture a new wire checkpoint from a batched response.
export async function peekFirstInference(store: CheckpointStore, identity: unknown,
  policyRevision = GENERATION_RECOVERY_REVISION): Promise<{ value: CheckpointValue | null; hasHistory: boolean }> {
  const identityHash = createHash("sha256").update(JSON.stringify(identity)).digest("hex");
  const policy = `policy-${createHash("sha256").update(JSON.stringify([policyRevision, identityHash])).digest("hex")}`;
  let round = 0, hasHistory = false;
  while (round < 3 && await store.read(`${policy}-round-${round}-failed`)) { round++; hasHistory = true; }
  if (round === 3) return { value: null, hasHistory: true };
  let value = await store.read(`${policy}-round-${round}-inference-${identityHash}`);
  if (value) return { value, hasHistory: true };
  if (round === 0) {
    let legacy = 0;
    while (legacy < 3 && await store.read(`round-${legacy}-failed`)) { legacy++; hasHistory = true; }
    if (legacy < 3) value = await store.read(`round-${legacy}-inference-${identityHash}`);
  }
  return { value, hasHistory: hasHistory || !!value };
}

export async function withGenerationCheckpoints<T>(store: CheckpointStore, operation: () => Promise<T>,
  policyRevision = GENERATION_RECOVERY_REVISION, guardDispatch = false, reviewOnly = false): Promise<T> {
  const current: Context = { reviewOnly, guardDispatch, store, generated: 0, round: -1, policyRevision };
  try {
    const result = await context.run(current, operation);
    if (current.reviewOnly) throw reviewMismatch();
    return result;
  }
  catch (error) {
    if (!reviewOnly && error instanceof AppError && error.code === "RESTART_SECTION" && current.round >= 0) {
      // A permanently rejected response must not trap every future retry in the
      // same cached failure. Accepted batch/segment maps live outside this round.
      await store.write(`${current.policy}-round-${current.round}-failed`, { content: "validation-failed" });
    }
    throw error;
  }
}

const dispatch = new AsyncLocalStorage<{ store: CheckpointStore; name: string }>();
export const uncertainDispatch = () => new AppError(409,
  "Chưa xác nhận được kết quả yêu cầu NVIDIA. Margin đã dừng gửi lại. Hãy đối chiếu lượt gọi và phần đã lưu trước khi tiếp tục.",
  "PROVIDER_UNCONFIRMED");

// A committed response wins. Otherwise only a definite refusal permits another
// attempt for this exact identity. A stopped process cannot infer non-delivery.
async function dispatchSlot(store: CheckpointStore, key: string) {
  for (let sequence = 0; sequence < 32; sequence++) {
    const name = key + "-send-" + sequence;
    const previous = await store.read(name);
    if (!previous) return { store, name };
    if ((await store.read(name + "-declined"))?.content !== previous.content) throw uncertainDispatch();
  }
  throw uncertainDispatch();
}

export async function recordProviderSend(attemptId: string) {
  const slot = dispatch.getStore();
  if (!slot) return;
  await slot.store.write(slot.name, { content: attemptId });
  if ((await slot.store.read(slot.name))?.content !== attemptId) throw uncertainDispatch();
  return () => slot.store.write(slot.name + "-declined", { content: attemptId });
}

const reviewMismatch = () => new AppError(409, "Không tìm thấy đúng lượt kiểm chứng cần khôi phục.", "REVIEW_REPLAY_MISMATCH");
export function isReviewReplay() { return context.getStore()?.reviewOnly === true; }

// This permits only the missing verification step and its downstream checks.
// The caller must demonstrate a defective receipt for the exact previous wire.
export function resumeReview() {
  const current = context.getStore();
  if (!current?.reviewOnly || !current.policy || current.round < 0 || current.round >= 3 || current.generated !== 0) throw reviewMismatch();
  current.reviewOnly = false;
}

// A read-only probe after the first inference established the signed policy.
// It cannot start a round, consume a request or migrate an older approval.
export async function savedInCurrentRound(identity: unknown) {
  const current = context.getStore();
  if (!current?.policy || current.round < 0 || current.round >= 3) return;
  const hash = createHash("sha256").update(JSON.stringify(identity)).digest("hex");
  return current.store.read(`${current.policy}-round-${current.round}-inference-${hash}`);
}

export async function checkpointInference(identity: unknown, generate: () => Promise<CheckpointValue>,
  onModelUsed?: (model: string) => void): Promise<string> {
  const current = context.getStore();
  const identityHash = createHash("sha256").update(JSON.stringify(identity)).digest("hex");
  if (current && current.round < 0) {
    // Every continuation starts at the same first inference. Its effective
    // request identifies the policy for this section's bounded repair rounds.
    // A changed model/prompt/controls may recover without discarding accepted maps.
    current.policy = `policy-${createHash("sha256").update(JSON.stringify([current.policyRevision, identityHash])).digest("hex")}`;
    current.round = 0;
    while (current.round < 3 && await current.store.read(`${current.policy}-round-${current.round}-failed`)) current.round++;
    if (current.round === 3) throw new AppError(502,
      "Phần nội dung này chưa đạt sau ba lượt. Đã dừng gọi AI; cần kiểm tra nguyên nhân trước khi tiếp tục. Các phần đã đạt và bản hiện hành vẫn được giữ.", "GENERATION_REVIEW_REQUIRED");
  }
  const key = `${current?.policy}-round-${current?.round || 0}-inference-${identityHash}`;
  let value = current ? await current.store.read(key) : null;
  if (!value && current?.round === 0 && !current.reviewOnly) {
    // Migrate only an exact request from a legacy round not marked rejected.
    // Failed legacy responses and prior failed rounds of this policy never replay.
    if (current.legacyRound === undefined) {
      current.legacyRound = 0;
      while (current.legacyRound < 3 && await current.store.read(`round-${current.legacyRound}-failed`)) current.legacyRound++;
    }
    if (current.legacyRound < 3) {
      value = await current.store.read(`round-${current.legacyRound}-inference-${identityHash}`);
      if (value) await current.store.write(key, value);
    }
  }
  if (!value) {
    if (current?.reviewOnly) throw reviewMismatch();
    if (current && current.generated >= 1) throw new GenerationContinuation();
    if (current) current.generated++;
    const slot = current?.guardDispatch ? await dispatchSlot(current.store, key) : undefined;
    value = await generateOnce(key, slot ? () => dispatch.run(slot, generate) : generate);
    // A failed save is a failure, not a completed step. The next request may
    // regenerate it; a missing acknowledgement never marks unreviewed work final.
    if (current) await current.store.write(key, value);
  }
  if (value.model) onModelUsed?.(value.model);
  if (value.exhausted) throw new ModelOutputExhausted(value.content);
  return value.content;
}

export function checkpointEvidence<T>(create: () => Promise<T>): Promise<T> {
  return checkpointSnapshot("evidence", create);
}

// Snapshot only task inputs. Inference results must use checkpointInference so the
// per-request dispatch limit and effective provider request remain authoritative.
export async function checkpointSnapshot<T>(key: string, create: () => Promise<T>): Promise<T> {
  const current = context.getStore();
  if (!current) return create();
  // Keep the exact evidence snapshot stable across draft/review requests so a
  // changing public search response cannot invalidate a saved prompt identity.
  const cached = await current.store.read(key);
  if (cached) return JSON.parse(cached.content) as T;
  if (current.reviewOnly) throw reviewMismatch();
  const value = await create();
  await current.store.write(key, { content: JSON.stringify(value) });
  return value;
}

const providerCooldown = 5 * 60_000;
function providerKey(model: string, bucket: number) { return `provider-unavailable-${model}-${bucket}`; }

export async function checkpointProviderUnavailable(model: string): Promise<boolean> {
  const current = context.getStore();
  if (!current) return false;
  const bucket = Math.floor(Date.now() / providerCooldown);
  for (const index of [bucket, bucket - 1]) {
    const marker = await current.store.read(providerKey(model, index));
    if (marker && Number(marker.content) > Date.now()) return true;
  }
  return false;
}

export async function markCheckpointProviderUnavailable(model: string): Promise<void> {
  const current = context.getStore();
  if (!current) return;
  await current.store.write(providerKey(model, Math.floor(Date.now() / providerCooldown)),
    { content: String(Date.now() + providerCooldown) });
}

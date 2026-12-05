import { createHash, randomUUID } from "node:crypto";
import { createAppData, listAppData, markAiUsageUnsent } from "./google";
import { AppError } from "./errors";
import { withInferenceContext, type InferenceContext } from "./provider-dispatch";

type Principal = { sub: string; accessToken: string };
export type ReserveInferenceQuota = (signal?: AbortSignal) => Promise<void | (() => Promise<void>)>;
type QuotaState = { countedBySubject: Map<string, { day: string; count: number }>;
  quotaQueueBySubject: Map<string, Promise<void>> };
const processGlobals = globalThis as typeof globalThis & { marginAiQuotaV1?: QuotaState };
const { countedBySubject, quotaQueueBySubject } = processGlobals.marginAiQuotaV1 ??=
  { countedBySubject: new Map(), quotaQueueBySubject: new Map() };

function positiveLimit(name: string, fallback: number, maximum: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > maximum) {
    throw new AppError(503, `${name} must be an integer from 1 to ${maximum}.`);
  }
  return value;
}

export function aiDailyCallLimit(): number { return positiveLimit("AI_DAILY_CALL_LIMIT", 200, 1000); }
function aiProcessConcurrency(): number { return positiveLimit("AI_PROCESS_CONCURRENCY", 5, 16); }
export function aiAccountConcurrency(): number { return positiveLimit("AI_ACCOUNT_CONCURRENCY", 5, 6); }

async function serializeQuota<T>(subject: string, work: () => Promise<T>): Promise<T> {
  const previous = quotaQueueBySubject.get(subject) || Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => { release = resolve; });
  quotaQueueBySubject.set(subject, current);
  await previous;
  try { return await work(); }
  finally {
    release();
    if (quotaQueueBySubject.get(subject) === current) quotaQueueBySubject.delete(subject);
  }
}

function checkQuotaSignal(signal?: AbortSignal) {
  if (signal?.aborted) throw new AppError(signal.reason?.name === "TimeoutError" ? 504 : 499, "AI request stopped before sending.");
}

async function reserveDailyCall(principal: Principal, signal?: AbortSignal): Promise<() => Promise<void>> {
  checkQuotaSignal(signal);
  const day = new Date().toISOString().slice(0, 10);
  const limit = aiDailyCallLimit();
  let count = 0;
  let pageToken: string | undefined;
  for (let page = 0; page < 10; page++) {
    const prior = await listAppData(principal.accessToken, { kind: "ai-usage", quotaDay: day,
      pageSize: Math.min(1000, limit - count), pageToken });
    count += prior.files?.length || 0;
    const known = countedBySubject.get(principal.sub);
    if (Math.max(count, known?.day === day ? known.count : 0) >= limit) {
      throw new AppError(429, `Your daily AI limit of ${limit} calls is reached. Try again tomorrow (UTC).`, "DAILY_AI_LIMIT");
    }
    pageToken = prior.nextPageToken;
    if (!pageToken) break;
    if (page === 9) throw new AppError(503, "Could not verify today's AI usage. Try again later.");
  }
  const known = countedBySubject.get(principal.sub);
  count = Math.max(count, known?.day === day ? known.count : 0);
  // Failures after sending still count. Only release a confirmed unsent attempt.
  checkQuotaSignal(signal);
  const meta = await createAppData(principal.accessToken, `ai-usage-${day}-${randomUUID()}.json`,
    { schema: 1, day, createdAt: new Date().toISOString() }, { kind: "ai-usage", quotaDay: day });
  countedBySubject.set(principal.sub, { day, count: count + 1 });
  return () => serializeQuota(principal.sub, async () => {
    await markAiUsageUnsent(principal.accessToken, meta, day);
    const current = countedBySubject.get(principal.sub);
    if (current?.day === day) countedBySubject.set(principal.sub, { day, count: Math.max(0, current.count - 1) });
  });
}

export async function withAiAdmission<T>(principal: Principal,
  operation: (reserveCall: ReserveInferenceQuota) => Promise<T>,
  context?: Omit<InferenceContext, "subject" | "account" | "accountLimit" | "processLimit">): Promise<T> {
  const account = createHash("sha256").update(principal.sub).digest("hex").slice(0, 12);
  const started = Date.now();
  try {
    return await withInferenceContext({ subject: principal.sub, account, accountLimit: aiAccountConcurrency(),
      processLimit: aiProcessConcurrency(), ...context },
      () => operation((signal) => serializeQuota(principal.sub, () => reserveDailyCall(principal, signal))));
  } catch (error) {
    if (!(error instanceof AppError) || error.status !== 202) {
      console.warn("ai_admission", { category: error instanceof AppError ? `app_${error.status}` : "unexpected",
        ...(error instanceof AppError && error.code ? { code: error.code } : {}),
        account, ...context, elapsedMs: Date.now() - started });
    }
    throw error;
  }
}

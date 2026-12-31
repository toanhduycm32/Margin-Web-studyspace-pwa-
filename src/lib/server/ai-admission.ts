import { createHash, randomUUID } from "node:crypto";
import { signMap } from "./crypto";
import { transaction, paused, subject } from "./section-quiz-runtime-store";
import { generateAppDataIds, createAppData, listAppData, markAiUsageUnsent } from "./google";
import { AppError } from "./errors";
import { dispatchId, inferenceTrace, sharedAdmission, providerEvent, withInferenceContext, type InferenceContext } from "./provider-dispatch";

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

export class DailyQuotaError extends AppError {
  constructor(limit: number, readonly resetAt: number) {
    super(429, "Your daily AI limit of " + limit + " calls is reached. Try again tomorrow (UTC).",
      "DAILY_AI_LIMIT", Math.max(1, resetAt - Date.now()));
  }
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

// Reserve by physical Drive ID before writing the mirror. A lost create
// acknowledgement leaves that unique slot charged even if listing lags.
async function reserveShared(principal:Principal,day:string,limit:number,signal?:AbortSignal) {
  const id=dispatchId();
  if (!id) throw paused();
  const owner=subject(principal.sub), attempt=signMap([principal.sub,id]);
  const trace=inferenceTrace();
  const task=signMap([owner,trace?.operationId,trace?.taskId]);
  const reset=Date.parse(day+"T00:00:00.000Z")+86_400_000;
  const seen=new Set<string>();
  let pageToken:string|undefined;
  for (let page=0;page<10;page++) {
    checkQuotaSignal(signal);
    const prior=await listAppData(principal.accessToken,{kind:"ai-usage",quotaDay:day,pageSize:1000,pageToken});
    if (!Array.isArray(prior.files) || prior.incompleteSearch) throw paused();
    for (const file of prior.files) {
      if (typeof file.id!=="string" || !file.id) throw paused();
      seen.add(signMap([owner,file.id]));
    }
    if (seen.size>=limit) throw new DailyQuotaError(limit,reset);
    pageToken=prior.nextPageToken;
    if (!pageToken) break;
    if (page===9) throw paused();
  }
  const [physical]=await generateAppDataIds(principal.accessToken,1);
  const key=signMap([owner,physical]);
  checkQuotaSignal(signal);
  const available=transaction(db=>{
    // Never replace a pending mirror with a fresh attempt. Independent
    // sibling reservations are allowed only while their seats are live.
    if (db.prepare(`SELECT 1 FROM quota q WHERE owner=? AND confirmed<>1 AND
      (task=? OR confirmed<0 OR NOT EXISTS
        (SELECT 1 FROM seats s WHERE s.owner=q.owner AND s.attempt=q.attempt AND s.expires>?))`)
      .get(owner,task,Date.now())) throw paused();
    const remember=db.prepare("INSERT OR IGNORE INTO quota(owner,day,attempt,physical,confirmed,sent) VALUES(?,?,?,?,1,1)");
    for (const prior of seen) remember.run(owner,day,"seen-"+prior,prior);
    const count=db.prepare("SELECT count(*) AS n FROM quota WHERE owner=? AND day=?").get(owner,day);
    if (Number(count?.n)>=limit) return false;
    if (Date.now()>=reset) throw paused();
    db.prepare("INSERT INTO quota(owner,day,attempt,physical,task) VALUES(?,?,?,?,?)").run(owner,day,attempt,key,task);
    return true;
  });
  if (!available) throw new DailyQuotaError(limit,reset);
  const meta=await createAppData(principal.accessToken,`ai-usage-${day}-${id}.json`,
    {schema:1,day,createdAt:new Date().toISOString()},{kind:"ai-usage",quotaDay:day},"",physical);
  if (meta.id!==physical || meta.appProperties?.kind!=="ai-usage" || meta.appProperties.quotaDay!==day ||
      meta.appProperties.app!=="margin-v1") throw paused();
  transaction(db=>{
    if (!db.prepare("UPDATE quota SET confirmed=1 WHERE owner=? AND day=? AND attempt=? AND physical=? AND confirmed=0")
      .run(owner,day,attempt,key).changes) throw paused();
  });
  providerEvent("quota_reserved");
  return ()=>serializeQuota(principal.sub,async()=>{
    // Exclude dispatch before awaiting Drive. On ambiguity the slot stays held.
    transaction(db=>{
      if (!db.prepare("UPDATE quota SET confirmed=-1 WHERE owner=? AND day=? AND attempt=? AND confirmed=1 AND sent=0")
        .run(owner,day,attempt).changes) throw paused();
    });
    await markAiUsageUnsent(principal.accessToken,meta,day);
    transaction(db=>{
      if (!db.prepare("DELETE FROM quota WHERE owner=? AND day=? AND attempt=? AND confirmed=-1 AND sent=0")
        .run(owner,day,attempt).changes) throw paused();
    });
    providerEvent("quota_unsent");
  });
}

async function reserveDailyCall(principal: Principal, signal?: AbortSignal): Promise<() => Promise<void>> {
  checkQuotaSignal(signal);
  const day = new Date().toISOString().slice(0, 10);
  const limit = aiDailyCallLimit();
  if (sharedAdmission()) return reserveShared(principal,day,limit,signal);
  let count = 0;
  let pageToken: string | undefined;
  for (let page = 0; page < 10; page++) {
    const prior = await listAppData(principal.accessToken, { kind: "ai-usage", quotaDay: day,
      pageSize: Math.min(1000, limit - count), pageToken });
    count += prior.files?.length || 0;
    const known = countedBySubject.get(principal.sub);
    if (Math.max(count, known?.day === day ? known.count : 0) >= limit) {
      throw new DailyQuotaError(limit, Date.parse(day + "T00:00:00.000Z") + 86_400_000);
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

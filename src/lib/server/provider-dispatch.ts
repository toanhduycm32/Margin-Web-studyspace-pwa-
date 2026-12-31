import { AsyncLocalStorage } from "node:async_hooks";
import { setTimeout as wait } from "node:timers/promises";
import { randomUUID } from "node:crypto";
import { signMap } from "./crypto";
import { event, runId, transaction, subject, paused } from "./section-quiz-runtime-store";
import { AppError } from "./errors";

export type InferenceContext = {
  section?: boolean;
  promptRevision?:string;
  subject: string;
  account: string;
  accountLimit: number;
  processLimit: number;
  operationId?: string;
  phase?: string;
  part?: number;
  pages?: string;
  taskId?: string;
  sourceCharacters?: number;
  suggestedQuestions?: number;
  estimatedOutputTokens?: number;
};
type LocalDispatch = InferenceContext & { attemptId?:string };
type Ticket = { scope: InferenceContext; start: () => void; cancel: () => void; defer: (error: AppError) => void };
type DispatchState = {
  context: AsyncLocalStorage<LocalDispatch>;
  waiting: Ticket[];
  bySubject: Map<string, number>;
  byPhase: Map<string, number>;
  active: number;
  reduction: number;
  successfulAttempts: number;
  lastSectionOwner?: string;
  lastThrottle: number;
  cooldownUntil: number;
  nextDispatchAt: number;
  inFlight: number;
  wakeup?: ReturnType<typeof setTimeout>;
};
// Next route bundles and development reloads can evaluate this module more
// than once. Inference capacity still belongs to the running Node process.
const processGlobals = globalThis as typeof globalThis & { marginProviderDispatchV1?: DispatchState };
const state: DispatchState = processGlobals.marginProviderDispatchV1 ??= {
  context: new AsyncLocalStorage(), waiting: [], bySubject: new Map(), byPhase: new Map(), active: 0,
  reduction: 0, successfulAttempts: 0, lastThrottle: 0, cooldownUntil: 0, nextDispatchAt: 0, inFlight: 0,
};
const { context, waiting, bySubject } = state;
const byPhase = state.byPhase ??= new Map();
function phaseKey(scope: InferenceContext, phase = scope.phase) {
  return scope.operationId && (phase === "semantic_understanding" || phase === "assessment_task")
    ? JSON.stringify([scope.subject, scope.operationId, phase]) : undefined;
}
// Local workers can live in separate Node processes. All provider paths
// then compete for the same account and machine seats in the runtime DB.
export const sharedAdmission = () => !process.env.VERCEL &&
  (process.env.MARGIN_SECTION_WORKER==="1" || !!process.env.MARGIN_RUNTIME_DB);
export const dispatchId = () => context.getStore()?.attemptId;
const cooldownUntil = () => sharedAdmission() ? transaction(db=>
  Number(db.prepare("SELECT cooldown FROM provider WHERE id=1").get()?.cooldown || 0)) : 0;

export function providerCooldownError() {
  const delay = Math.max(state.cooldownUntil,cooldownUntil()) - Date.now();
  return delay > 0 ? new AppError(429, "NVIDIA requests are cooling down after provider throttling.",
    "PROVIDER_COOLDOWN", delay) : undefined;
}
export const providerStarted = () => ++state.inFlight;
export const providerFinished = () => { state.inFlight--; };
export const withInferenceContext = <T>(metadata: InferenceContext, work: () => Promise<T>) => context.run(metadata, work);
export function withInferencePhase<T>(phase: string, work: () => Promise<T>) {
  const scope = context.getStore();
  return scope ? context.run({ ...scope, phase }, work) : work();
}
export const inferenceTrace = () => {
  const scope = context.getStore();
  if (!scope) return undefined;
  const { subject: _subject, accountLimit: _accountLimit, processLimit: _processLimit, ...trace } = scope;
  return trace;
};

export function providerThrottled(delay: number) {
  const scope = context.getStore();
  const now = Date.now();
  state.cooldownUntil = Math.max(state.cooldownUntil, now + delay);
  if (sharedAdmission()) transaction(db=>db.prepare(`INSERT INTO provider VALUES(1,?)
    ON CONFLICT(id) DO UPDATE SET cooldown=max(cooldown,excluded.cooldown)`).run(state.cooldownUntil));
  if (scope && now - state.lastThrottle > 1_000) state.reduction = Math.min(scope.processLimit - 1, state.reduction + 1);
  state.lastThrottle = now;
  state.nextDispatchAt = Math.max(state.nextDispatchAt, state.cooldownUntil);
  state.successfulAttempts = 0;
  const cooldown = providerCooldownError();
  // Move known cooldown out of queued HTTP requests. The caller can resume
  // from its own checkpoint after the stated delay without owning a slot.
  if (cooldown) for (const ticket of waiting.splice(0)) ticket.defer(cooldown);
  pump();
}

export function providerSucceeded() {
  if (context.getStore() && state.reduction && ++state.successfulAttempts >= 8) {
    state.reduction--; state.successfulAttempts = 0;
  }
}

function pump() {
  if (state.wakeup) { clearTimeout(state.wakeup); state.wakeup = undefined; }
  for (let index = 0; index < waiting.length;) {
    let ticket = waiting[index];
    const maximum = Math.max(1, ticket.scope.processLimit - state.reduction);
    if (state.active >= maximum) break;
    // Interleave candidate owners without moving a legacy ticket behind a
    // newly arrived one. Preserve FIFO order within an owner's queue.
    if (ticket.scope.section && ticket.scope.subject === state.lastSectionOwner) {
      const alternate = waiting.findIndex((t,i) => i > index && !!t.scope.section &&
        t.scope.subject !== state.lastSectionOwner && (bySubject.get(t.scope.subject) || 0) < t.scope.accountLimit);
      if (alternate >= 0) {
        waiting.splice(index,0,...waiting.splice(alternate,1));
        ticket = waiting[index];
      }
    }
    const owned = bySubject.get(ticket.scope.subject) || 0;
    if (owned >= ticket.scope.accountLimit) { index++; continue; }
    const now = Date.now();
    if (now < state.nextDispatchAt) {
      state.wakeup = setTimeout(pump, Math.min(2_147_483_647, state.nextDispatchAt - now));
      return;
    }
    // Within the eligible operation allow the other phase to start when all
    // active work belongs to one phase. Keep the original account ordering.
    const activePhase = phaseKey(ticket.scope);
    const alternate = ticket.scope.phase === "semantic_understanding" ? "assessment_task" : "semantic_understanding";
    const alternateKey = phaseKey(ticket.scope, alternate);
    let selected = index;
    if (activePhase && alternateKey && byPhase.has(activePhase) && !byPhase.has(alternateKey)) {
      const match = waiting.findIndex((next) => phaseKey(next.scope) === alternateKey);
      if (match >= 0) { selected = match; ticket = waiting[match]; }
    }
    waiting.splice(selected, 1);
    if (ticket.scope.section) state.lastSectionOwner = ticket.scope.subject;
    state.active++;
    bySubject.set(ticket.scope.subject, owned + 1);
    const selectedPhase = phaseKey(ticket.scope);
    if (selectedPhase) byPhase.set(selectedPhase, (byPhase.get(selectedPhase) || 0) + 1);
    if (state.reduction) state.nextDispatchAt = now + 2_000;
    ticket.start();
  }
}

type Observation = {
  requestedModel?:string; returnedModel?:string; effort?:string; bytes?:number;
  inputTokens?:number; outputTokens?:number; status?:number; elapsed?:number;
};
type ProviderEvent = "dispatch_ready"|"quota_reserved"|"quota_unsent"|"provider_intent"|"guard_refused"|"provider_dispatch"|
  "provider_received"|"transport_unknown";
export function providerEvent(kind:ProviderEvent, data:Observation={}) {
  if (!sharedAdmission()) return;
  const scope=context.getStore();
  if (!scope?.attemptId) throw paused();
  const owner=subject(scope.subject), run=scope.operationId ? runId(owner,scope.operationId) : "library";
  const attempt=signMap([scope.subject,scope.attemptId]);
  const label=(value?:string)=>typeof value==="string" && /^[\w./:-]{1,96}$/.test(value) ? value : null;
  const count=(value?:number)=>value!==undefined && Number.isSafeInteger(value) && value>=0 ? value : null;
  const elapsed=count(data.elapsed);
  transaction(db=>{
    if (kind==="provider_intent") {
      const now=Date.now();
      if (!db.prepare("SELECT 1 FROM seats WHERE attempt=? AND owner=? AND expires>?").get(attempt,owner,now) ||
          !db.prepare("SELECT 1 FROM quota WHERE owner=? AND day=? AND attempt=? AND confirmed=1 AND sent=0")
            .get(owner,new Date(now).toISOString().slice(0,10),attempt)) throw paused();
      const delay=Number(db.prepare("SELECT cooldown FROM provider WHERE id=1").get()?.cooldown || 0)-now;
      if (delay>0) throw new AppError(429,"NVIDIA requests are cooling down.","PROVIDER_COOLDOWN",delay);
      db.prepare("UPDATE quota SET sent=1 WHERE owner=? AND attempt=?").run(owner,attempt);
    }
    if (kind==="guard_refused") {
      if (!db.prepare("UPDATE quota SET sent=0 WHERE owner=? AND attempt=? AND sent=1")
        .run(owner,attempt).changes) throw paused();
    }
    event(db,owner,run,kind,attempt,null,elapsed,"provider");
    db.prepare("INSERT INTO inference VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)").run(
      signMap([owner,run,"provider",kind,attempt]),attempt,scope.taskId ? signMap([scope.subject,scope.taskId]) : null,
      label(scope.phase),label(data.requestedModel),label(data.returnedModel),label(data.effort),count(data.bytes),
      count(data.inputTokens),count(data.outputTokens),count(data.status),elapsed,label(scope.promptRevision));
  });
}

async function sharedSeat<T>(scope:InferenceContext, id:string, ready:number, work:()=>Promise<T>, signal?:AbortSignal) {
  if (!sharedAdmission()) return work();
  const attempt=signMap([scope.subject,id]), owner=subject(scope.subject);
  for (;;) {
    signal?.throwIfAborted();
    const cooldown=providerCooldownError();
    if (cooldown) throw cooldown;
    const acquired=transaction(db=>{
      const now=Date.now();
      db.prepare("DELETE FROM seats WHERE expires<=?").run(now);
      const seats=db.prepare("SELECT count(*) AS total, count(*) FILTER (WHERE owner=?) AS owned FROM seats").get(owner)!;
      if (Number(seats.total)>=scope.processLimit || Number(seats.owned)>=scope.accountLimit) return false;
      db.prepare("INSERT INTO seats VALUES(?,?,?)").run(attempt,owner,now+3*3600000);
      return true;
    });
    if (acquired) break;
    await wait(100,undefined,{signal});
  }
  const renewal=setInterval(()=>{
    try{
      const now=Date.now();
      transaction(db=>db.prepare("UPDATE seats SET expires=? WHERE attempt=? AND owner=? AND expires>?")
        .run(now+3*3600000,attempt,owner,now));
    }catch{console.warn("ai_seat_renewal_unconfirmed")}
  },60000);
  renewal.unref();
  try {
    providerEvent("dispatch_ready",{elapsed:Date.now()-ready});
    return await work();
  } finally {
    clearInterval(renewal);
    transaction(db=>db.prepare("DELETE FROM seats WHERE attempt=? AND owner=?").run(attempt,owner));
  }
}

// An admitted request claims capacity for its quota check and actual fetch.
// The metrics count those phases separately. Queued requests hold no quota.
export async function dispatchProvider<T>(work: () => Promise<T>, signal?: AbortSignal, attemptId?: string): Promise<T> {
  const scope = context.getStore();
  if (!scope) return work(); // Direct diagnostic probes manage their own load.
  const cooldown = providerCooldownError();
  if (cooldown) throw cooldown;
  if (waiting.length >= 48) throw new AppError(503, "AI capacity is temporarily full. Retry shortly.", "AI_PROCESS_SATURATED");
  const ready = Date.now();
  const trace = { ...inferenceTrace(), attemptId, readyAt: new Date(ready).toISOString() };
  return new Promise<T>((resolve, reject) => {
    const ticket: Ticket = {
      scope,
      cancel: () => {
        const index = waiting.indexOf(ticket);
        if (index >= 0) waiting.splice(index, 1);
        signal?.removeEventListener("abort", ticket.cancel);
        const timedOut = signal?.reason?.name === "TimeoutError";
        console.info("ai_dispatch", { ...trace, waitMs: Date.now() - ready, outcome: timedOut ? "timeout" : "cancelled" });
        reject(new AppError(timedOut ? 504 : 499, timedOut ? "AI waited too long for available capacity." : "Processing stopped."));
        pump();
      },
      defer: (error) => {
        signal?.removeEventListener("abort", ticket.cancel);
        console.info("ai_dispatch", { ...trace, waitMs: Date.now() - ready, outcome: "deferred", retryAfterMs: error.retryAfterMs });
        reject(error);
      },
      // The worker releasing a slot can belong to another segment or
      // account. Restore the enqueueing request's entire async context,
      // including its signed send marker, before quota and network work.
      start: AsyncLocalStorage.bind(() => {
        signal?.removeEventListener("abort", ticket.cancel);
        console.info("ai_dispatch", { ...trace, waitMs: Date.now() - ready, outcome: "started", queueDepth: waiting.length,
          active: state.active, effectiveLimit: Math.max(1, scope.processLimit - state.reduction) });
        const id=attemptId || randomUUID();
        void Promise.resolve().then(()=>context.run({...scope,attemptId:id},()=>sharedSeat(scope,id,ready,work,signal))).then(resolve, reject).finally(() => {
          state.active--;
          const phase = phaseKey(scope);
          if (phase) {
            const remainingInPhase = (byPhase.get(phase) || 1) - 1;
            if (remainingInPhase) byPhase.set(phase, remainingInPhase);
            else byPhase.delete(phase);
          }
          const remaining = (bySubject.get(scope.subject) || 1) - 1;
          if (remaining) bySubject.set(scope.subject, remaining);
          else bySubject.delete(scope.subject);
          pump();
        });
      }),
    };
    if (signal?.aborted) { ticket.cancel(); return; }
    signal?.addEventListener("abort", ticket.cancel, { once: true });
    waiting.push(ticket);
    pump();
  });
}

import { AsyncLocalStorage } from "node:async_hooks";
import { AppError } from "./errors";

export type InferenceContext = {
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
type Ticket = { scope: InferenceContext; start: () => void; cancel: () => void; defer: (error: AppError) => void };
type DispatchState = {
  context: AsyncLocalStorage<InferenceContext>;
  waiting: Ticket[];
  bySubject: Map<string, number>;
  byPhase: Map<string, number>;
  active: number;
  reduction: number;
  successfulAttempts: number;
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
export function providerCooldownError() {
  const delay = state.cooldownUntil - Date.now();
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
    state.active++;
    bySubject.set(ticket.scope.subject, owned + 1);
    const selectedPhase = phaseKey(ticket.scope);
    if (selectedPhase) byPhase.set(selectedPhase, (byPhase.get(selectedPhase) || 0) + 1);
    if (state.reduction) state.nextDispatchAt = now + 2_000;
    ticket.start();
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
        void Promise.resolve().then(work).then(resolve, reject).finally(() => {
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

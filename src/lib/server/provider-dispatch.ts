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
};
type Ticket = { scope: InferenceContext; start: () => void; cancel: () => void };
type DispatchState = {
  context: AsyncLocalStorage<InferenceContext>;
  waiting: Ticket[];
  bySubject: Map<string, number>;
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
  context: new AsyncLocalStorage(), waiting: [], bySubject: new Map(), active: 0,
  reduction: 0, successfulAttempts: 0, lastThrottle: 0, cooldownUntil: 0, nextDispatchAt: 0, inFlight: 0,
};
const { context, waiting, bySubject } = state;
export const providerCooldownMs = () => Math.max(0, state.cooldownUntil - Date.now());
export const providerStarted = () => ++state.inFlight;
export const providerFinished = () => { state.inFlight--; };
export const withInferenceContext = <T>(metadata: InferenceContext, work: () => Promise<T>) => context.run(metadata, work);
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
    const ticket = waiting[index];
    const maximum = Math.max(1, ticket.scope.processLimit - state.reduction);
    if (state.active >= maximum) break;
    const owned = bySubject.get(ticket.scope.subject) || 0;
    if (owned >= ticket.scope.accountLimit) { index++; continue; }
    const now = Date.now();
    if (now < state.nextDispatchAt) {
      state.wakeup = setTimeout(pump, state.nextDispatchAt - now);
      return;
    }
    waiting.splice(index, 1);
    state.active++;
    bySubject.set(ticket.scope.subject, owned + 1);
    if (state.reduction) state.nextDispatchAt = now + 2_000;
    ticket.start();
  }
}

// Only fetch/stream time owns capacity. Authorization, quota Drive I/O,
// checkpoint read/write, research, and future retry waits are outside it.
export async function dispatchProvider<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  const scope = context.getStore();
  if (!scope) return work(); // Direct diagnostic probes manage their own load.
  if (waiting.length >= 48) throw new AppError(503, "AI capacity is temporarily full. Retry shortly.", "AI_PROCESS_SATURATED");
  const trace = inferenceTrace();
  const ready = Date.now();
  return new Promise<T>((resolve, reject) => {
    const ticket: Ticket = {
      scope,
      cancel: () => {
        const index = waiting.indexOf(ticket);
        if (index >= 0) waiting.splice(index, 1);
        signal?.removeEventListener("abort", ticket.cancel);
        const timedOut = signal?.reason?.name === "TimeoutError";
        reject(new AppError(timedOut ? 504 : 499, timedOut ? "AI waited too long for available capacity." : "Processing stopped."));
        pump();
      },
      start: () => {
        signal?.removeEventListener("abort", ticket.cancel);
        console.info("ai_dispatch", { ...trace, waitMs: Date.now() - ready, queueDepth: waiting.length,
          active: state.active, effectiveLimit: Math.max(1, scope.processLimit - state.reduction) });
        void Promise.resolve().then(() => context.run(scope, work)).then(resolve, reject).finally(() => {
          state.active--;
          const remaining = (bySubject.get(scope.subject) || 1) - 1;
          if (remaining) bySubject.set(scope.subject, remaining);
          else bySubject.delete(scope.subject);
          pump();
        });
      },
    };
    if (signal?.aborted) { ticket.cancel(); return; }
    signal?.addEventListener("abort", ticket.cancel, { once: true });
    waiting.push(ticket);
    pump();
  });
}

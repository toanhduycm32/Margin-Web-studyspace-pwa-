import { ApiError } from "./api";
import type { ProviderBackpressure } from "./provider-backpressure";

function retryDelay(delay: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(new Error("Đã dừng xử lý."));
  return new Promise((resolve, reject) => {
    const abort = () => { clearTimeout(timer); reject(new Error("Đã dừng xử lý.")); };
    const timer = setTimeout(() => { signal.removeEventListener("abort", abort); resolve(); }, delay);
    signal.addEventListener("abort", abort, { once: true });
  });
}

export async function learningRequest<T>(pressure: ProviderBackpressure, signal: AbortSignal,
  ready: () => Promise<void>, send: () => Promise<T>, onThrottle: () => void): Promise<T> {
  let retries = 0, deferrals = 0;
  for (;;) {
    await ready();
    await pressure.wait(signal, pressure.recovering);
    try {
      const response = await send();
      pressure.success();
      return response;
    } catch (error) {
      if (!(error instanceof ApiError) || signal.aborted) throw error;
      // A queued request was returned before dispatch. A different worker's
      // 429 must not spend this request's model retry allowance.
      if (error.code === "PROVIDER_COOLDOWN") {
        pressure.pause(error.retryAfterMs);
        if (++deferrals > 12) throw error;
        onThrottle();
        continue;
      }
      if (error.code === "PROVIDER_THROTTLED") {
        pressure.throttle(error.retryAfterMs);
        onThrottle();
      }
      const timeout = error.status === 504 || error.code === "PROVIDER_TIMEOUT";
      const transient = ["PROVIDER_THROTTLED", "PROVIDER_UPSTREAM", "PROVIDER_NETWORK",
        "AI_PROCESS_SATURATED"].includes(error.code || "");
      if ((!timeout && !transient) || retries >= (timeout ? 1 : 4)) throw error;
      await retryDelay(1000 * 2 ** retries++ + Math.random() * 500, signal);
    }
  }
}

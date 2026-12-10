export class ProviderBackpressure {
  private capacity: number;
  private cooledUntil = 0;
  private successes = 0;
  private successiveLimits = 0;
  private nextDispatchAt = 0;
  constructor(private readonly target: number) { this.capacity = target; }
  get limit() { return this.capacity; }
  get workerLimit() { return this.capacity < this.target ? this.capacity : this.capacity + 4; }
  get recovering() { return this.capacity < this.target || this.cooledUntil > 0 && Date.now() < this.cooledUntil + 20_000; }
  get readyAt() { return this.cooledUntil; }
  pause(retryAfterMs = 20_000, at = Date.now()): void {
    const delay = Number.isFinite(retryAfterMs) ? retryAfterMs : 20_000;
    this.cooledUntil = Math.max(this.cooledUntil, at + Math.max(1000, delay));
    // Stagger the requests released by a shared cooldown instead of sending
    // the entire waiting pool back to the provider in one burst.
    this.nextDispatchAt = Math.max(this.nextDispatchAt, this.cooledUntil);
  }
  throttle(retryAfterMs = 20_000, at = Date.now()): void {
    // Capacity returns slowly. The delay increases only for consecutive
    // rejections, so a recovered provider does not inherit a two-minute wait.
    const delay = Math.min(120_000, 20_000 * 2 ** this.successiveLimits);
    this.successiveLimits = Math.min(3, this.successiveLimits + 1);
    this.capacity = Math.max(1, this.capacity - 1);
    this.pause(Math.max(delay, retryAfterMs), at);
    this.successes = 0;
  }
  success(at = Date.now()): void {
    if (at < this.cooledUntil) return;
    this.successiveLimits = 0;
    if (this.capacity >= this.target) return;
    if (++this.successes >= 6) {
      this.capacity++; this.successes = 0;
    }
  }
  async wait(signal: AbortSignal, pace = true): Promise<void> {
    while (true) {
      if (signal.aborted) throw new Error("Đã dừng xử lý.");
      const now = Date.now();
      const readyAt = Math.max(this.cooledUntil, pace ? this.nextDispatchAt : 0);
      if (now >= readyAt) {
        if (pace) this.nextDispatchAt = now + 2000;
        return;
      }
      await new Promise<void>((resolve, reject) => {
        const onAbort = () => { clearTimeout(timer); reject(new Error("Đã dừng xử lý.")); };
        const timer = setTimeout(() => { signal.removeEventListener("abort", onAbort); resolve(); },
          Math.min(2000, readyAt - now));
        signal.addEventListener("abort", onAbort, { once: true });
      });
    }
  }
}

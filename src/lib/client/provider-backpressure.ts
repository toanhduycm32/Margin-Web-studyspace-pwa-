export class ProviderBackpressure {
  private capacity: number;
  private cooledUntil = 0;
  private successes = 0;
  private nextDispatchAt = 0;
  // Every model-dependent task shares a dispatch cadence from the first
  // request; a cooldown must not release a burst of waiting workers.
  private paced = true;
  constructor(private readonly target: number) { this.capacity = target; }
  get limit() { return this.capacity; }
  get readyAt() { return this.cooledUntil; }
  pause(retryAfterMs = 20_000, at = Date.now()): void {
    const delay = Number.isFinite(retryAfterMs) ? retryAfterMs : 20_000;
    this.cooledUntil = Math.max(this.cooledUntil, at + Math.max(1000, delay));
    // Stagger the requests released by a shared cooldown instead of sending
    // the entire waiting pool back to the provider in one burst.
    this.paced = true;
    this.nextDispatchAt = Math.max(this.nextDispatchAt, this.cooledUntil);
  }
  throttle(retryAfterMs = 20_000, at = Date.now()): void {
    this.capacity = Math.max(1, this.capacity - 1);
    this.pause(Math.max(20_000, retryAfterMs), at);
    this.successes = 0;
  }
  success(at = Date.now()): void {
    if (at < this.cooledUntil) return;
    if (this.capacity >= this.target) return;
    if (++this.successes >= 6) {
      this.capacity++; this.successes = 0;
    }
  }
  async wait(signal: AbortSignal, pace = true): Promise<void> {
    while (true) {
      if (signal.aborted) throw new Error("Đã dừng xử lý.");
      const now = Date.now();
      const readyAt = Math.max(this.cooledUntil, pace && this.paced ? this.nextDispatchAt : 0);
      if (now >= readyAt) {
        if (pace && this.paced) this.nextDispatchAt = now + 2000;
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

export type WorkPoolResult<T> = { results: Array<T | undefined>; error?: unknown; completed: number };

// Ready segments occupy freed slots immediately. Results keep their source index
// even when provider responses arrive in a different order.
export async function runWorkPool<T>(total: number, concurrency: number | (() => number),
  run: (index: number) => Promise<T>, onComplete: (index: number, completed: number) => void,
  signal?: AbortSignal, order?: number[]): Promise<WorkPoolResult<T>> {
  const initial = typeof concurrency === "function" ? concurrency() : concurrency;
  if (!Number.isInteger(total) || total < 0 || !Number.isInteger(initial) || initial < 1 || initial > 6) {
    throw new Error("Invalid learning-work pool size.");
  }
  if (order && (order.length !== total || new Set(order).size !== total ||
      order.some((index) => !Number.isInteger(index) || index < 0 || index >= total))) {
    throw new Error("Invalid learning-work order.");
  }
  const results: Array<T | undefined> = Array(total).fill(undefined);
  let cursor = 0, completed = 0, active = 0, error: unknown;
  const waiters = new Set<() => void>();
  const wake = () => { for (const release of waiters) release(); waiters.clear(); };
  const worker = async () => {
    while (cursor < total && error === undefined && !signal?.aborted) {
      const limit = typeof concurrency === "function" ? concurrency() : concurrency;
      if (!Number.isInteger(limit) || limit < 1 || limit > initial) throw new Error("Invalid adaptive pool capacity.");
      if (active >= limit) {
        await new Promise<void>((resolve) => { waiters.add(resolve); });
        continue;
      }
      const index = order ? order[cursor++] : cursor++;
      active++;
      try {
        results[index] = await run(index);
        completed++;
        onComplete(index, completed);
      } catch (caught) { if (error === undefined) error = caught; }
      finally { active--; wake(); }
    }
  };
  await Promise.all(Array.from({ length: Math.min(total, initial) }, worker));
  if (signal?.aborted && error === undefined) error = new Error("Đã dừng xử lý. Thử lại để tiếp tục từ phần đã lưu.");
  return { results, error, completed };
}

export function completedPrefix<T>(results: Array<T | undefined>): T[] {
  const prefix: T[] = [];
  for (const result of results) {
    if (result === undefined) break;
    prefix.push(result);
  }
  return prefix;
}

export type DependentWork = { dependencies: number[]; priority?: number; preparesSource?: boolean };

// A dependent job becomes runnable only after its prerequisites finish. Waiting
// for a semantic map does not occupy a slot that could start another request.
export async function runDependentWorkPool<T>(jobs: DependentWork[], concurrency: number | (() => number),
  run: (index: number) => Promise<T>, onComplete: (index: number, completed: number) => void,
  signal?: AbortSignal, independentFailure?: (error: unknown, index: number) => boolean): Promise<WorkPoolResult<T>> {
  const initial = typeof concurrency === "function" ? concurrency() : concurrency;
  if (!Number.isInteger(initial) || initial < 1 || initial > 12 || jobs.some((job, index) =>
    !Array.isArray(job.dependencies) || new Set(job.dependencies).size !== job.dependencies.length ||
    job.dependencies.some((dependency) => !Number.isInteger(dependency) || dependency < 0 ||
      dependency >= jobs.length || dependency === index))) throw new Error("Invalid dependent learning work.");
  const results: Array<T | undefined> = Array(jobs.length).fill(undefined);
  const state = jobs.map(() => "pending" as "pending" | "running" | "done" | "blocked");
  let active = 0, completed = 0, error: unknown, blockedError: unknown;
  return await new Promise<WorkPoolResult<T>>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", pump);
      resolve({ results, error: error ?? blockedError, completed });
    };
    const pump = () => {
      if (signal?.aborted && error === undefined) error = new Error("Đã dừng xử lý. Thử lại để tiếp tục từ phần đã lưu.");
      if (error !== undefined) { if (!active) finish(); return; }
      const limit = typeof concurrency === "function" ? concurrency() : concurrency;
      if (!Number.isInteger(limit) || limit < 1 || limit > initial) {
        error = new Error("Invalid adaptive pool capacity.");
        if (!active) finish();
        return;
      }
      while (active < limit) {
        const candidates = jobs.map((job, index) => ({ job, index }))
          .filter(({ job, index }) => state[index] === "pending" &&
            job.dependencies.every((dependency) => state[dependency] === "done"))
          .sort((a, b) => (a.job.priority || 0) - (b.job.priority || 0) || a.index - b.index);
        const preparing = jobs.filter((job, index) => job.preparesSource && state[index] === "running").length;
        const ready = (preparing < Math.max(1, Math.floor(limit / 3))
          ? candidates.find(({ job }) => job.preparesSource) : undefined) || candidates[0];
        if (!ready) break;
        const index = ready.index;
        state[index] = "running"; active++;
        void run(index).then((result) => {
          results[index] = result; state[index] = "done"; completed++;
          onComplete(index, completed);
        }).catch((caught) => {
          if (independentFailure?.(caught, index)) { state[index] = "blocked"; blockedError ??= caught; }
          else error ??= caught;
        })
          .finally(() => { active--; pump(); });
      }
      if (!active) {
        if (completed !== jobs.length && error === undefined && blockedError === undefined)
          error = new Error("Learning work has an unresolved dependency.");
        finish();
      }
    };
    signal?.addEventListener("abort", pump, { once: true });
    pump();
  });
}

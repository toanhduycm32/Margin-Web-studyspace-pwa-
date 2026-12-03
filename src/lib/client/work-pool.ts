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

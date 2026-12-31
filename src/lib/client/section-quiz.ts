import { manifestInput, sha, type Shard, type Progress, type SectionRequest } from "../shared/section-quiz";
import type { QuizBudget } from "../shared/quiz-budget";
import type { ArtifactRecord } from "../shared/types";

export async function sectionInventory(documentId: string, md5: string, budget: QuizBudget, pages: Shard["pages"]) {
  const ranges = budget.ranges.map(({ startPage, endPage }, index) =>
    ({ index, pages: pages.slice(startPage - 1, endPage) }));
  const shards = await Promise.all(ranges.map(sha));
  return { ranges, contract: { version: "section-v1" as const, shards,
    inventory: await sha(manifestInput(documentId,md5,budget,shards)) } };
}

export function exactBank(expected: ArtifactRecord, actual: ArtifactRecord, documentId: string, md5: string, operationId: string) {
  if (!expected.sectionProof || actual.documentId !== documentId || actual.id !== expected.id ||
      actual.sourceMd5 !== md5 || actual.generation?.operationId !== operationId ||
      actual.kind !== "quiz" || actual.completion !== "complete" || JSON.stringify(expected) !== JSON.stringify(actual))
    throw Error("Không mở được đúng bản đã lưu. Giữ mã lượt để tiếp tục.");
}

export async function driveSections(ranges: Shard[], workers: number, signal: AbortSignal, ready: () => Promise<void>,
  send: (action: SectionRequest["action"], shard?: Shard) => Promise<Progress>, display: (p: Progress) => void) {
  let progress = await send("status");
  display(progress);
  const update = (p: Progress) => {
    if (p.sequence >= progress.sequence) { progress = p; display(p); }
  };
  if (progress.tasks.some(t => t.state === "cancelled")) update(await send("resume"));
  for (const shard of ranges) {
    if (progress.received.includes(shard.index)) continue;
    await ready();
    update(await send("ingest",shard));
  }
  let stop = false;
  async function advance() {
    try {
      while (!stop && !progress.manifest && !progress.blocked) {
        await ready();
        if (stop || progress.manifest || progress.blocked) break;
        const before = progress.sequence;
        update(await send("advance"));
        if (before === progress.sequence && !progress.manifest) {
          await new Promise<void>(resolve => setTimeout(resolve, Math.min(3000, Math.max(500,(progress.nextAt || 0)-Date.now()))));
          if (!signal.aborted && !stop) update(await send("status"));
        }
      }
    } finally { stop = true; }
  }
  const all = await Promise.allSettled(Array.from({ length: Math.max(1, Math.min(5,workers || 1)) },advance));
  signal.throwIfAborted();
  const error = all.find(r => r.status === "rejected");
  if (error?.status === "rejected") throw error.reason;
  if (!progress.manifest) throw Error(progress.blocked || "Giữ tiến độ. Hãy kiểm tra lại lượt này.");
  return progress.manifest;
}

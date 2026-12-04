import { createHash } from "node:crypto";
import { indexDocumentSource, locateSourceQuote } from "../shared/document-source";
import type { SemanticUnderstanding, SemanticTarget } from "./semantic-understanding";
import { ASSESSMENT_WORK_VERSION } from "../shared/limits";
export type AssessmentTask = { id: string; startPage: number; endPage: number; source: string;
  understanding: SemanticUnderstanding; suggestedQuestions: number; mode: "theory" | "clinical" | "continuity" };

// Budget the response before dispatch. These are request packing estimates,
// never quotas for accepted items or preferred question types.
const PACKING_WEIGHT = 15;
const weight = (target: SemanticTarget) => target.intent === "clinical" || target.support?.length ? 2 : 1;
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

export function constructAssessmentWork(source: string, understanding: SemanticUnderstanding): AssessmentTask[] {
  const pages = indexDocumentSource(source);
  const targets = [...new Map(understanding.targets.map((target) =>
    [target.id || `${target.page}:${target.concept}:${target.assess}`, target])).values()]
    .sort((a, b) => a.page - b.page);
  const sourceBacked = targets.filter((target) =>
    target.sourceExcerpt && locateSourceQuote(pages, target.page, target.sourceExcerpt).length);
  const groups: Array<{ first: number; last: number; assigned: SemanticTarget[] }> = [];
  let first = 0, assigned: SemanticTarget[] = [], pressure = 0;
  for (let index = 0; index < pages.length; index++) {
    const page = pages[index].page;
    const next = sourceBacked.filter((target) => target.page === page);
    const nextWeight = next.reduce((sum, target) => sum + weight(target), 0);
    const bridge = pages[index].blocks[0]?.continuesPrevious || sourceBacked.some((target) =>
      target.page >= page ? target.support?.some((span) => span.page < page) :
        target.support?.some((span) => span.page >= page));
    if (index > first && assigned.length && next.length && pressure + nextWeight > PACKING_WEIGHT && !bridge) {
      groups.push({ first, last: index - 1, assigned }); first = index; assigned = []; pressure = 0;
    }
    assigned.push(...next); pressure += nextWeight;
  }
  if (pages.length) groups.push({ first, last: pages.length - 1, assigned });
  return groups.flatMap((group) => {
    const selected = pages.slice(group.first, group.last + 1);
    if (!selected.some((page) => page.blocks.some((block) => !["excluded", "unreadable"].includes(block.kind)))) return [];
    const startPage = selected[0].page, endPage = selected.at(-1)!.page;
    const mode = group.assigned.some((target) => target.intent === "clinical") ? "clinical" :
      group.assigned.some((target) => target.support?.some((span) => span.page !== target.page)) ||
        selected.some((page) => page.blocks[0]?.continuesPrevious) ? "continuity" : "theory";
    // Dense passages can need multiple independent briefs even on one page.
    // Each verified target belongs to one brief; every source page is still
    // made available once or more so the author can notice omissions.
    const batches: SemanticTarget[][] = [[]];
    let batchWeight = 0;
    for (const target of group.assigned) {
      if (batchWeight + weight(target) > PACKING_WEIGHT && batches.at(-1)!.length) {
        batches.push([]); batchWeight = 0;
      }
      batches.at(-1)!.push(target); batchWeight += weight(target);
    }
    return batches.map((batch, index) => {
      const text = selected.map((page) => `Page ${page.page}\n${page.text}`).join("\n\n");
      const selectedUnderstanding = { ...understanding, startPage, endPage, targets: batch };
      return { id: digest([ASSESSMENT_WORK_VERSION, startPage, endPage, index, batch, text]).slice(0, 20),
        startPage, endPage, source: text, understanding: selectedUnderstanding,
        suggestedQuestions: batch.length || Math.max(1, Math.ceil(text.length / 2200)),
        mode: batch.some((target) => target.intent === "clinical") ? "clinical" :
          mode === "continuity" || batch.some((target) => target.support?.length) ? "continuity" : "theory" };
    });
  });
}

import { createHash } from "node:crypto";
import { indexDocumentSource, locateSourceQuote } from "../shared/document-source";
import type { SemanticUnderstanding, SemanticTarget } from "./semantic-understanding";
import { ASSESSMENT_WORK_VERSION } from "../shared/limits";
import { sourceEvidence } from "../shared/source-evidence";
export type AssessmentTask = { id: string; startPage: number; endPage: number; source: string;
  understanding: SemanticUnderstanding; suggestedQuestions: number; mode: "theory" | "clinical" | "continuity";
  sourceBlockIds?: string[] };

// Budget the response before dispatch. These are request packing estimates,
// never quotas for accepted items or preferred question types.
const PACKING_WEIGHT = 15;
const weight = (target: SemanticTarget) => target.intent === "clinical" || target.support?.length ? 2 : 1;
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

// Give every block a primary brief. Overlap is intentional where two briefs
// need the same premise, heading or continuation. Original E IDs stay stable.
function assignSourceBlocks(pages: ReturnType<typeof indexDocumentSource>, batches: SemanticTarget[][]) {
  const blocks = pages.flatMap((page) => page.blocks).filter((block) => !["excluded", "unreadable"].includes(block.kind));
  const positions = new Map(blocks.map((block, index) => [block.id, index]));
  const primary = batches.map((batch) => batch.flatMap((target) =>
    locateSourceQuote(pages, target.page, target.sourceExcerpt || "").map((id) => positions.get(id)!)));
  const selected = primary.map((indices) => new Set(indices));
  for (const [index] of blocks.entries()) {
    const distances = primary.map((indices) => Math.min(...indices.map((position) => Math.abs(position - index))));
    selected[distances.indexOf(Math.min(...distances))].add(index);
  }
  return batches.map((batch, batchIndex) => {
    const indices = selected[batchIndex];
    for (const target of batch) for (const support of target.support || []) {
      for (const id of locateSourceQuote(pages, support.page, support.excerpt)) indices.add(positions.get(id)!);
    }
    for (const index of [...indices]) {
      const heading = blocks.findLastIndex((block, position) => position < index && block.kind === "heading");
      if (heading >= 0) indices.add(heading);
      let first = index, last = index;
      while (blocks[first]?.continuesPrevious && first > 0) indices.add(--first);
      while (blocks[last + 1]?.continuesPrevious) indices.add(++last);
      // A table/list entry is often interpreted under its neighbouring label.
      if (["table_text", "list"].includes(blocks[index].kind) && blocks[index - 1]?.page === blocks[index].page)
        indices.add(index - 1);
    }
    return blocks.filter((_, index) => indices.has(index)).map((block) => block.id);
  });
}

export function assessmentSource(task: AssessmentTask, expand = false) {
  const full = sourceEvidence(task.source);
  if (!task.sourceBlockIds || expand) return { text: full.text, refs: undefined };
  const selected = new Set(task.sourceBlockIds);
  const blocks = indexDocumentSource(task.source).flatMap((page) => page.blocks).filter((block) => selected.has(block.id));
  const lines = full.text.split("\n");
  const references = new Map(full.anchors.filter((anchor) => !anchor.marker).map((anchor) => [anchor.lineIndex, anchor.id]));
  const refs = new Set<string>();
  let page = 0;
  const text = blocks.map((block) => {
    const header = block.page !== page ? `Page ${block.page}\n` : "";
    page = block.page;
    for (let line = block.firstLine; line <= block.lastLine; line++) {
      const ref = references.get(line);
      if (ref) refs.add(ref);
    }
    return header + lines.slice(block.firstLine, block.lastLine + 1).join("\n");
  }).join("\n\n");
  return refs.size && text.length < full.text.length ? { text, refs } : { text: full.text, refs: undefined };
}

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
    const sourceBlocks = batches.length > 1 ? assignSourceBlocks(selected, batches) : undefined;
    const text = selected.map((page) => `Page ${page.page}\n${page.text}`).join("\n\n");
    return batches.map((batch, index) => {
      const selectedUnderstanding = { ...understanding, startPage, endPage, targets: batch };
      return { id: digest([ASSESSMENT_WORK_VERSION, startPage, endPage, index, batch, text]).slice(0, 20),
        startPage, endPage, source: text, understanding: selectedUnderstanding, sourceBlockIds: sourceBlocks?.[index],
        suggestedQuestions: batch.length || Math.max(1, Math.ceil(text.length / 2200)),
        mode: batch.some((target) => target.intent === "clinical") ? "clinical" :
          mode === "continuity" || batch.some((target) => target.support?.length) ? "continuity" : "theory" };
    });
  });
}

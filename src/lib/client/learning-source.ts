import type { DocumentSection } from "../shared/types";
import { MAX_SOURCE_WINDOW_CHARACTERS, readablePageText, type BoundaryContext } from "../shared/source-context";
import { indexDocumentSource } from "../shared/document-source";
import { MAX_CHUNKS, MAX_CHUNK_CHARACTERS, type TextPage } from "./extract";
import { NEMOTRON_LEARNING_PLAN } from "../shared/limits";
import type { GenerationOperation } from "../shared/types";

type LearningSource = {
  section: DocumentSection;
  startPage: number;
  endPage: number;
  text: string;
  emptyPages: number[];
  excluded: boolean;
  groupIndex: number | null;
};
const SOURCE_BUDGET = 14_000;
const CONTINUATION_BUDGET = 18_000;

// This layer groups original pages directly by lesson and source capacity.
// Both learning actions use the same windows. Each writer chooses its work
// after the server prepares an understanding of the source.
export function learningSource(original: TextPage[], learning: TextPage[], sections: DocumentSection[],
  executionPlan?: GenerationOperation["executionPlan"]) {
  const combined = executionPlan === NEMOTRON_LEARNING_PLAN;
  const sourceBudget = combined ? 22_000 : SOURCE_BUDGET;
  const continuationBudget = combined ? 25_000 : CONTINUATION_BUDGET;
  const headingBoundary = combined ? 16_000 : 10_000;
  const coverage: LearningSource[] = [], groups: LearningSource[] = [];
  let nextPage = 1;
  for (const section of sections) {
    if (section.startPage !== nextPage || section.endPage > original.length || section.endPage < nextPage)
      throw new Error("Cấu trúc bài học không bao phủ liên tục các trang PDF.");
    let current: LearningSource | undefined;
    let readable = 0;
    const flush = () => {
      if (!current) return;
      if (readable >= 40 && section.role !== "front_matter") {
        current.groupIndex = groups.length;
        groups.push(current);
      }
      coverage.push(current);
      current = undefined;
      readable = 0;
    };
    for (; nextPage <= section.endPage; nextPage++) {
      const row = original[nextPage - 1], selected = learning[nextPage - 1];
      if (row?.page !== nextPage || selected?.page !== nextPage)
        throw new Error("Các trang PDF trích xuất không khớp thứ tự.");
      const text = readablePageText(selected.text);
      const unreadable = !row.text.trim();
      const rendered = `Page ${nextPage}\n${text || (unreadable ? "[No extractable text]" : "[Excluded from learning input]")}`;
      if (rendered.length > MAX_CHUNK_CHARACTERS) throw new Error(`Trang ${nextPage} chứa quá nhiều chữ để xử lý an toàn.`);
      const beginsHeading = current && current.text.length >= headingBoundary &&
        indexDocumentSource(rendered)[0]?.blocks.slice(0, 2).some((block) => block.kind === "heading");
      if (current) {
        const size = current.text.length + rendered.length + 2;
        const priorMarker = current.text.lastIndexOf(`Page ${current.endPage}\n`);
        const continuation = size > sourceBudget && size <= continuationBudget &&
          indexDocumentSource(`${current.text.slice(priorMarker)}\n\n${rendered}`)[1]?.blocks[0]?.continuesPrevious;
        if (beginsHeading || (size > sourceBudget && !continuation)) flush();
      }
      current ||= { section, startPage: nextPage, endPage: nextPage, text: "", emptyPages: [], excluded: true, groupIndex: null };
      current.endPage = nextPage;
      current.text += `${current.text ? "\n\n" : ""}${rendered}`;
      if (unreadable) current.emptyPages.push(nextPage);
      if (text) { current.excluded = false; readable += text.length; }
    }
    flush();
  }
  if (nextPage !== original.length + 1 || !coverage.length || coverage.length > MAX_CHUNKS)
    throw new Error("Tài liệu vượt phạm vi xử lý theo bài hiện tại.");
  return { coverage, groups };
}

export function summaryBoundaryContext(coverage: LearningSource[], index: number): BoundaryContext | undefined {
  const current = coverage[index];
  if (!current || current.excluded) return;
  const first = (range: LearningSource) => range.text.split(/\n\n(?=Page \d+\n)/u, 1)[0];
  const last = (range: LearningSource) => range.text.slice(range.text.lastIndexOf(`Page ${range.endPage}\n`));
  const bridges = (left: string, right: string) => indexDocumentSource(`${left}\n\n${right}`)[1]?.blocks[0]?.continuesPrevious;
  const context: BoundaryContext = {};
  let remaining = MAX_SOURCE_WINDOW_CHARACTERS - current.text.length;
  const before = coverage[index - 1];
  if (before?.section.id === current.section.id) {
    const page = last(before);
    if (page.length + 2 <= remaining && bridges(page, first(current))) {
      context.before = { page: before.endPage, text: page.slice(page.indexOf("\n") + 1) };
      remaining -= page.length + 2;
    }
  }
  const after = coverage[index + 1];
  if (after?.section.id === current.section.id) {
    const page = first(after);
    if (page.length + 2 <= remaining && bridges(last(current), page))
      context.after = { page: after.startPage, text: page.slice(page.indexOf("\n") + 1) };
  }
  return context.before || context.after ? context : undefined;
}

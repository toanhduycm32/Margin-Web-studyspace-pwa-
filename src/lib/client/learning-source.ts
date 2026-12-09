import type { DocumentSection } from "../shared/types";
import { MAX_SOURCE_WINDOW_CHARACTERS, readablePageText, type BoundaryContext } from "../shared/source-context";
import { indexDocumentSource } from "../shared/document-source";
import { MAX_CHUNKS, MAX_CHUNK_CHARACTERS, type TextPage } from "./extract";
import { isNemotronLearningPlan, NEMOTRON_COMPACT_PLAN, NEMOTRON_PROFESSIONAL_PLAN, NEMOTRON_QUIZ_QUALITY_PLAN, NEMOTRON_QUIZ_REPAIR_PLAN } from "../shared/limits";
import { sourceLearningDemands } from "../shared/education";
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
const COMPLEX_SOURCE_BUDGET = 12_000;
const COMPLEX_CONTINUATION_BUDGET = 14_000;

// This layer groups original pages directly by lesson and source capacity.
// Both actions preserve lesson order. Dense professional work can use
// smaller windows so the writer can finish within its reasoning budget.
export function learningSource(original: TextPage[], learning: TextPage[], sections: DocumentSection[],
  executionPlan?: GenerationOperation["executionPlan"], kind?: GenerationOperation["kind"]) {
  const combined = isNemotronLearningPlan(executionPlan);
  const repairQuiz = kind === "quiz" && executionPlan === NEMOTRON_QUIZ_REPAIR_PLAN;
  const splitComplex = kind !== undefined && (executionPlan === NEMOTRON_COMPACT_PLAN ||
    executionPlan === NEMOTRON_QUIZ_QUALITY_PLAN ||
    (kind === "summary" && executionPlan === NEMOTRON_PROFESSIONAL_PLAN));
  const sourceBudget = repairQuiz ? 7_000 : combined ? 22_000 : SOURCE_BUDGET;
  const continuationBudget = repairQuiz ? 8_500 : combined ? 25_000 : CONTINUATION_BUDGET;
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
      const beginsAssessmentTopic = repairQuiz && current && current.text.length >= 3_000 &&
        /^(?:\d+\.\s*)?(?:phân loại|chẩn đoán|triệu chứng|điều trị|dự phòng|classification|diagnosis|management)(?:\s|[:.]|$)/iu.test(text);
      if (current) {
        const size = current.text.length + rendered.length + 2;
        // Dense work can consume the full reasoning budget before its
        // first final token. Separate it at a page boundary and keep continuations.
        const complex = splitComplex && size > COMPLEX_SOURCE_BUDGET &&
          sourceLearningDemands(current.text + "\n\n" + rendered).reasoning;
        const pageBudget = complex ? COMPLEX_SOURCE_BUDGET : sourceBudget;
        const pageContinuationBudget = complex ? COMPLEX_CONTINUATION_BUDGET : continuationBudget;
        const priorMarker = current.text.lastIndexOf(`Page ${current.endPage}\n`);
        const continuation = size > pageBudget && size <= pageContinuationBudget &&
          indexDocumentSource(`${current.text.slice(priorMarker)}\n\n${rendered}`)[1]?.blocks[0]?.continuesPrevious;
        if (beginsHeading || (beginsAssessmentTopic && !continuation) || (size > pageBudget && !continuation)) flush();
      }
      current ||= { section, startPage: nextPage, endPage: nextPage, text: "", emptyPages: [], excluded: true, groupIndex: null };
      current.endPage = nextPage;
      current.text += `${current.text ? "\n\n" : ""}${rendered}`;
      if (unreadable) current.emptyPages.push(nextPage);
      if (text) { current.excluded = false; readable += text.length; }
    }
    flush();
  }
  if ((splitComplex || repairQuiz) && coverage.length > MAX_CHUNKS)
    return learningSource(original, learning, sections, executionPlan);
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

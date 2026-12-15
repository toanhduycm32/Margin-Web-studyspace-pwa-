import type { DocumentSection } from "../shared/types";
import { MAX_SOURCE_WINDOW_CHARACTERS, readablePageText, type BoundaryContext } from "../shared/source-context";
import { selectWitnesses } from "../shared/academic-relations";
import { indexDocumentSource } from "../shared/document-source";
import { MAX_CHUNKS, MAX_CHUNK_CHARACTERS, type TextPage } from "./extract";
import { ADAPTIVE_QUIZ_PROFILE, BOUNDED_QUIZ_PROFILE, isNemotronLearningPlan, NEMOTRON_COMPACT_PLAN, NEMOTRON_PROFESSIONAL_PLAN, NEMOTRON_QUIZ_COVERAGE_PLAN, NEMOTRON_QUIZ_QUALITY_PLAN, NEMOTRON_QUIZ_REPAIR_PLAN } from "../shared/limits";
import { sourceLearningDemands } from "../shared/education";
import type { GenerationOperation } from "../shared/types";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { boundedReadablePages, documentSections, sectionLearningText, studyMaterials } from "./structure";
import { packAssessmentWindows } from "./assessment-batches";

export type LearningSource = {
  section: DocumentSection;
  startPage: number;
  endPage: number;
  text: string;
  emptyPages: number[];
  excluded: boolean;
  groupIndex: number | null;
  parts?: number[];
};
const SOURCE_BUDGET = 14_000;
const CONTINUATION_BUDGET = 18_000;
const COMPLEX_SOURCE_BUDGET = 12_000;
const COMPLEX_CONTINUATION_BUDGET = 14_000;

// Both preflight and resume must derive the same windows and hashes. A stored
// operation without a format marker predates table and role recovery.
export async function prepareStudySource(pdf: PDFDocumentProxy, extracted: TextPage[], options:
  Pick<GenerationOperation, "kind" | "executionPlan" | "quizProfile" | "quizBudget" | "sourceFormat">) {
  const { kind, executionPlan, quizProfile, quizBudget } = options;
  const current = options.sourceFormat === "layout-v2";
  const coverage = kind === "quiz" && executionPlan === NEMOTRON_QUIZ_COVERAGE_PLAN;
  const bounded = coverage && quizProfile === BOUNDED_QUIZ_PROFILE;
  const raw = current ? extracted : extracted.map(({ page, text, legacyText }) => ({ page, text: legacyText ?? text }));
  const pages = current || quizBudget ? boundedReadablePages(raw, !current) : raw;
  const sections = quizBudget?.sections ?? await documentSections(pdf, pages, current);
  const materials = current || coverage
    ? studyMaterials(pages, sections, kind, current || bounded || quizProfile === ADAPTIVE_QUIZ_PROFILE)
    : undefined;
  const teaching = materials?.pages ?? sectionLearningText(pages, sections);
  const plan = learningSource(pages, teaching, sections, executionPlan, kind, quizProfile);
  const semanticPlan = current && bounded ? packAssessmentWindows(plan) : plan;
  return { pages, sections, materials, semanticPlan };
}

// Knowledge identity must not depend on which action first opened the book.
// Both actions exclude held-out tests and planning-only goals for this projection.
// Summary and Quiz still use their own instructional pages for generation.
export function academicWitnesses(study: Awaited<ReturnType<typeof prepareStudySource>>) {
  return selectWitnesses(studyMaterials(study.pages, study.sections, "quiz", true).pages, study.sections);
}

// This layer groups original pages directly by lesson and source capacity.
// Both actions preserve lesson order. Dense professional work can use
// smaller windows so the writer can finish within its reasoning budget.
export function learningSource(original: TextPage[], learning: TextPage[], sections: DocumentSection[],
  executionPlan?: GenerationOperation["executionPlan"], kind?: GenerationOperation["kind"],
  quizProfile?: GenerationOperation["quizProfile"]) {
  const combined = isNemotronLearningPlan(executionPlan);
  const repairQuiz = kind === "quiz" && executionPlan === NEMOTRON_QUIZ_REPAIR_PLAN;
  const coveragePlan = executionPlan === NEMOTRON_QUIZ_COVERAGE_PLAN;
  const coverageQuiz = kind === "quiz" && coveragePlan;
  const adaptiveQuiz = coverageQuiz && quizProfile === ADAPTIVE_QUIZ_PROFILE;
  const boundedQuiz = coverageQuiz && quizProfile === BOUNDED_QUIZ_PROFILE;
  const splitComplex = kind !== undefined && (executionPlan === NEMOTRON_COMPACT_PLAN ||
    executionPlan === NEMOTRON_QUIZ_QUALITY_PLAN ||
    (kind === "summary" && executionPlan === NEMOTRON_PROFESSIONAL_PLAN));
  const sourceBudget = boundedQuiz || repairQuiz ? 7_000 : coverageQuiz ? 3_200 : combined ? 22_000 : SOURCE_BUDGET;
  const continuationBudget = boundedQuiz || repairQuiz ? 8_500 : coverageQuiz ? 4_000 : combined ? 25_000 : CONTINUATION_BUDGET;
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
      const text = readablePageText(selected.text, coveragePlan);
      const unreadable = !row.text.trim();
      const rendered = `Page ${nextPage}\n${text || (unreadable ? "[No extractable text]" : "[Excluded from learning input]")}`;
      if (rendered.length > MAX_CHUNK_CHARACTERS) throw new Error(`Trang ${nextPage} chứa quá nhiều chữ để xử lý an toàn.`);
      const beginsHeading = current && current.text.length >= headingBoundary &&
        indexDocumentSource(rendered)[0]?.blocks.slice(0, 2).some((block) => block.kind === "heading");
      const beginsAssessmentTopic = current && (
        (boundedQuiz || repairQuiz) && current.text.length >= 3_000 &&
          /^(?:\d+\.\s*)?(?:phân loại|chẩn đoán|triệu chứng|điều trị|dự phòng|classification|diagnosis|management)(?:\s|[:.]|$)/iu.test(text) ||
        coverageQuiz && !boundedQuiz && current.text.length >= 1_100 &&
          /^(?:\d+\.\s*)?(?:nguyên nhân|sinh lý|cơ chế|phân loại|chẩn đoán|triệu chứng|điều trị|dự phòng|etiology|mechanisms?|classification|diagnosis|management|prevention)(?:\s|[:.]|$)/iu.test(text));
      if (current) {
        const size = current.text.length + rendered.length + 2;
        // Dense work can consume the full reasoning budget before its
        // first final token. Separate it at a page boundary and keep continuations.
        const complex = splitComplex && size > COMPLEX_SOURCE_BUDGET &&
          sourceLearningDemands(current.text + "\n\n" + rendered).reasoning;
        const routineQuiz = adaptiveQuiz && size > sourceBudget &&
          !sourceLearningDemands(current.text + "\n\n" + rendered).reasoning;
        const pageBudget = routineQuiz ? 5_600 : complex ? COMPLEX_SOURCE_BUDGET : sourceBudget;
        const pageContinuationBudget = routineQuiz ? 6_500 : complex ? COMPLEX_CONTINUATION_BUDGET : continuationBudget;
        const priorMarker = current.text.lastIndexOf(`Page ${current.endPage}\n`);
        const continuation = size > pageBudget && size <= pageContinuationBudget &&
          indexDocumentSource(`${current.text.slice(priorMarker)}\n\n${rendered}`)[1]?.blocks[0]?.continuesPrevious;
        const separateExcluded = coverageQuiz && !boundedQuiz && !unreadable && current.excluded === Boolean(text);
        if (separateExcluded || beginsHeading || (beginsAssessmentTopic && !continuation) || (size > pageBudget && !continuation)) flush();
      }
      current ||= { section, startPage: nextPage, endPage: nextPage, text: "", emptyPages: [], excluded: true, groupIndex: null };
      current.endPage = nextPage;
      current.text += `${current.text ? "\n\n" : ""}${rendered}`;
      if (unreadable) current.emptyPages.push(nextPage);
      if (text) { current.excluded = false; readable += text.length; }
    }
    flush();
  }
  if (!boundedQuiz && (splitComplex || repairQuiz || coverageQuiz) && coverage.length > MAX_CHUNKS)
    return learningSource(original, learning, sections, executionPlan);
  if (nextPage !== original.length + 1 || !coverage.length || coverage.length > (boundedQuiz ? 5_000 : MAX_CHUNKS))
    throw new Error("Tài liệu vượt phạm vi xử lý theo bài hiện tại.");
  return { coverage, groups };
}

export function summaryBoundaryContext(coverage: readonly LearningSource[], index: number, includeAdjacent = false): BoundaryContext | undefined {
  const current = coverage[index];
  if (!current || current.excluded) return;
  const first = (range: LearningSource) => range.text.split(/\n\n(?=Page \d+\n)/u, 1)[0];
  const last = (range: LearningSource) => range.text.slice(range.text.lastIndexOf(`Page ${range.endPage}\n`));
  const bridges = (left: string, right: string) => indexDocumentSource(`${left}\n\n${right}`)[1]?.blocks[0]?.continuesPrevious;
  const readable = (page: string) => !/^Page \d+\n\[(?:No extractable text|Excluded from learning input)/u.test(page);
  const context: BoundaryContext = {};
  let remaining = Math.min(MAX_SOURCE_WINDOW_CHARACTERS - current.text.length, includeAdjacent ? 4_800 : Infinity);
  const before = coverage[index - 1];
  if (before?.section.id === current.section.id) {
    const page = last(before);
    if (page.length + 2 <= remaining && (includeAdjacent ? readable(page) : bridges(page, first(current)))) {
      context.before = { page: before.endPage, text: page.slice(page.indexOf("\n") + 1) };
      remaining -= page.length + 2;
    }
  }
  const after = coverage[index + 1];
  if (after?.section.id === current.section.id) {
    const page = first(after);
    if (page.length + 2 <= remaining && (includeAdjacent ? readable(page) : bridges(last(current), page)))
      context.after = { page: after.startPage, text: page.slice(page.indexOf("\n") + 1) };
  }
  return context.before || context.after ? context : undefined;
}

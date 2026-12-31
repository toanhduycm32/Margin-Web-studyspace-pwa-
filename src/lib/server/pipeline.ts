import { reopenSegments, segmentRef } from "./quiz-view";
const names = new WeakMap<SignedMap,string>();
export function chunkResponse(result:ChunkResult, kind:string) {
  if (kind !== "quiz" || "pending" in result) return result;
  const name=names.get(result);
  if (!name) throw new AppError(409,"Chưa xác nhận phần đã lưu.");
  return segmentRef(name,result);
}
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { ChunkResult, DocumentSection, EvidenceMode, GenerationOperation, LearningObjective, MapRecord, QuizAssessmentOpportunity, QuizEducationalCoverage, QuizQuestion, QuizQuestionV2, QuizStudyGuide, ResponseType, SignedMap } from "@/lib/shared/types";
import type { DocumentUnderstandingChunk } from "@/lib/shared/document-understanding";
import { completesQuizTaskCoverage, selectQuizPublication, selectUsefulQuestions, usesDirectExaminationScope } from "@/lib/shared/quiz";
import { QUESTION_FAMILIES, STUDY_RULE_VERSION, summaryProfile, type SummaryProfile } from "@/lib/shared/study-rules";
import { signMap, verifyMap } from "./crypto";
import { AppError } from "./errors";
import { modelName, NEMOTRON_MODEL } from "./nvidia";
import { checkedPdf, generationOperation, getDocumentRecord, getMap, saveArtifact, saveMap } from "./store";
import { withAiAdmission } from "./ai-admission";
import { checkpointEvidence, GenerationContinuation, isReviewReplay, withGenerationCheckpoints } from "./generation-checkpoints";
import { driveCheckpointStore } from "./checkpoint-store";
import { sectionQuestionFormats } from "../shared/learning-workload";
import { sourceWindow, type BoundaryContext } from "../shared/source-context";
import { polishMedicalTypography } from "../shared/medical-typography";
import { assembleStudySummary, mergeSummarySelections, renderSummaryBlocks } from "../shared/summary-provenance";
import { generateModelQuestions, generateModelSummary } from "./model-centric-generation";
import { generateSummaryWork } from "./summary-work";
import { conflictingAgeLines, locatedSummaryLines } from "./source-conflicts";
import { classifyStudyDomain } from "@/lib/shared/study-rules";
import { retrieveAssessmentEvidence, retrieveOpportunityEvidence } from "./evidence";
import { contiguousSource, loadSemantic, semanticTargetId, sourceContainsExcerptOnPage } from "./semantic-understanding";
import { constructAssessmentWork } from "./assessment-work";
import { ADAPTIVE_QUIZ_PROFILE, ASSESSMENT_WORK_VERSION, BOUNDED_QUIZ_PROFILE, MAX_BOUNDED_QUIZ_ITEMS, isNemotronLearningPlan, NEMOTRON_QUIZ_COVERAGE_PLAN, NEMOTRON_QUIZ_QUALITY_PLAN, NEMOTRON_QUIZ_REPAIR_PLAN, QUIZ_COVERAGE_CONTINUATION_STEPS, QUIZ_PLAN_REVISION, SUMMARY_WORK_VERSION } from "../shared/limits";
import { aiExecutionPolicy } from "./execution-policy";
import { SOURCE_SPAN_FORMAT, sourceCatalog } from "../shared/source-catalog";
import { generateNemotronWindow } from "./nemotron-learning";
import { generateQuizV5 } from "./quiz-learning-v5";
import { requireAcademicProfile } from "./academic-profile";
import { creditExamDesign } from "./exam-discovery";
import { buildAcademicBrief } from "./academic-work";
import { assessmentReview, reviewAcademicQuestions } from "./academic-review";
import { loadKnowledge } from "./knowledge-store";
import { composeKnowledge } from "./chapter-knowledge";
import { quizAssessmentSkills, sourcePulpCase } from "./quiz-assessment-skills";
import { quizTextIssue } from "./quiz-option-review";
import { boundedCoverage, boundedRangeLimit, checkBoundedMap, completeBoundedRanges } from "./bounded-quiz";

export type AiPrincipal = { sub: string; accessToken: string };

export type ChunkInput = {
  kind: "summary" | "quiz";
  operationId: string;
  documentId: string;
  sourceMd5: string;
  chunkIndex: number;
  chunkCount: number;
  startPage: number;
  endPage: number;
  pageCount: number;
  requestedCount: number;
  emptyPages: number[];
  text: string;
  boundaryContext?: BoundaryContext;
  quizStudyGuide?: QuizStudyGuide;
  understanding?: DocumentUnderstandingChunk;
  semanticRef?: string;
  assessmentWorkVersion?: string;
  summaryWorkVersion?: string;
  section: DocumentSection;
  summaryProfile?: SummaryProfile;
  wordTarget?: number;
  plannedFormats?: ResponseType[];
  plannedFamilies?: string[];
  evidenceMode?: EvidenceMode;
  objectives?: LearningObjective[];
  learningPlan?: SignedMap;
  excluded?: boolean;
  resumeId?: string;
  reviewOnly?: true;
  repair?: { round: number; base: SignedMap };
  // Optional look-ahead hint. It never changes this member's map identity.
  selectionPeer?: ChunkInput;
};

function validQuizCount(value: number): boolean { return Number.isInteger(value) && value >= 1 && value <= 800; }
const operationPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_SEGMENT_RETRIES = 2;
const activeSegments = new Map<string, Promise<ChunkResult>>();

function focusedQuizTargets(map: MapRecord): string[] {
  if (map.executionPlan !== NEMOTRON_QUIZ_COVERAGE_PLAN || map.segmentStatus !== "partial" || map.emptyPages.length) return [];
  const revision = map.segmentRetry?.revision;
  const beforeFocusedPass = revision === MAX_SEGMENT_RETRIES;
  const beforeChoiceReview = revision === MAX_SEGMENT_RETRIES + 1 && !map.focusedChoiceReviewVersion;
  if (!beforeFocusedPass && !beforeChoiceReview) return [];
  const assessed = assessedObjectives(map.questions || []);
  const pending = new Set(map.retryWork);
  const targets = (map.quizBlueprint || []).filter(({ priority, id }) =>
    priority === "essential" && !assessed.has(id) && pending.has(`quiz-opportunity:${id}`));
  if (beforeChoiceReview && (targets.length !== 1 || targets[0].format !== "select_all" ||
      !usesDirectExaminationScope(targets[0].q))) return [];
  return targets.map(({ id }) => id);
}

function canResume(map: MapRecord, slotLimit?: number) {
  return map.segmentStatus === "partial" && ((map.segmentRetry?.revision || 0) < MAX_SEGMENT_RETRIES
    ? (!!slotLimit && (map.quizBlueprint?.length ?? 0) < slotLimit ||
      (map.retryWork ? map.retryWork.length > 0 : !map.emptyPages.length))
    : !slotLimit && focusedQuizTargets(map).length > 0);
}

function validQuizStudyGuide(value: unknown): value is QuizStudyGuide {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).some((key) => key !== "objectives" && key !== "patterns")) return false;
  const { objectives, patterns } = value as QuizStudyGuide;
  return Array.isArray(objectives) && objectives.length <= 8 &&
    objectives.every((objective) => typeof objective === "string" && objective.length <= 400 && !!objective.trim()) &&
    Array.isArray(patterns) && patterns.length <= 3 && new Set(patterns).size === patterns.length &&
    patterns.every((pattern) => ["distinguish_findings", "compare_mechanisms", "interpret_case"].includes(pattern));
}

function assessedObjectives(questions: QuizQuestion[]) {
  return new Set(questions.flatMap((question) => "objectiveId" in question && question.objectiveId ? [question.objectiveId] : []));
}

function educationalCoverage(blueprint: QuizAssessmentOpportunity[], questions: QuizQuestion[], processingIncomplete: boolean): QuizEducationalCoverage {
  const targets = [...new Map(blueprint.map((task) => [task.id, task])).values()];
  const assessed = assessedObjectives(questions);
  const remaining = targets.filter((task) => task.priority === "essential" && !assessed.has(task.id))
    .map(({ id, k, q }) => ({ id, concept: k, objective: q }));
  return {
    planned: targets.length,
    covered: targets.filter(({ id }) => assessed.has(id)).length,
    remaining,
    status: processingIncomplete || !targets.length || remaining.length ? "incomplete" : "complete",
  };
}

function validSection(section: DocumentSection | undefined, pageCount: number, startPage: number, endPage: number): boolean {
  return !!section && /^section-\d{1,4}$/.test(section.id) && typeof section.title === "string" &&
    section.title.length >= 3 && section.title.length <= 110 &&
    ["outline", "heading", "inferred"].includes(section.source) &&
    (section.role === undefined || ["instruction", "front_matter"].includes(section.role)) &&
    Number.isInteger(section.startPage) && Number.isInteger(section.endPage) && section.startPage >= 1 &&
    section.endPage <= pageCount && section.startPage <= startPage && section.endPage >= endPage;
}

function validChunk(input: ChunkInput) {
  const adaptive = input?.assessmentWorkVersion === ASSESSMENT_WORK_VERSION;
  const grounded = input?.summaryWorkVersion === SUMMARY_WORK_VERSION;
  if (!input || !["summary", "quiz"].includes(input.kind) || !operationPattern.test(input.operationId || "") ||
      (input.resumeId !== undefined && (typeof input.resumeId !== "string" || !operationPattern.test(input.resumeId))) ||
      typeof input.documentId !== "string" || typeof input.sourceMd5 !== "string" ||
      !/^[a-f0-9]{32}$/i.test(input.sourceMd5) || typeof input.text !== "string" ||
      input.text.length > 50_000 || !Number.isInteger(input.chunkCount) || input.chunkCount < 1 || input.chunkCount > 5000 ||
      !Number.isInteger(input.chunkIndex) || input.chunkIndex < 0 || input.chunkIndex >= input.chunkCount ||
      !Number.isInteger(input.pageCount) || input.pageCount < 1 || input.pageCount > 5000 ||
      !Number.isInteger(input.startPage) || !Number.isInteger(input.endPage) || input.startPage < 1 ||
      input.endPage < input.startPage || input.endPage > input.pageCount ||
      !validSection(input.section, input.pageCount, input.startPage, input.endPage) ||
      (input.evidenceMode !== undefined && !["pdf", "research"].includes(input.evidenceMode)) ||
      (input.semanticRef !== undefined && ((input.kind !== "quiz" && !grounded) ||
        !/^semantic-[0-9a-f-]{36}-\d{1,3}(?:-[a-f0-9]{20})?\.json$/i.test(input.semanticRef))) ||
      !Array.isArray(input.emptyPages) || input.emptyPages.some((page) => !Number.isInteger(page) || page < input.startPage || page > input.endPage) ||
      (input.kind === "summary" && (input.requestedCount !== 0 || !Number.isInteger(input.wordTarget) ||
        (input.wordTarget || 0) < 20 || (input.wordTarget || 0) > 1800)) ||
      (input.assessmentWorkVersion !== undefined && (!adaptive || input.kind !== "quiz" ||
        input.requestedCount !== 0 || input.plannedFormats || input.plannedFamilies ||
        input.understanding || input.objectives || input.learningPlan || input.repair ||
        !contiguousSource(input.text, input.startPage, input.endPage))) ||
      (input.summaryWorkVersion !== undefined && (!grounded || input.kind !== "summary" ||
        input.assessmentWorkVersion || input.understanding || input.repair ||
        (input.evidenceMode && input.evidenceMode !== "pdf") ||
        !contiguousSource(input.text, input.startPage, input.endPage))) ||
      (input.kind === "quiz" && !adaptive && (!validQuizCount(input.requestedCount) ||
        !Array.isArray(input.plannedFormats) || !Array.isArray(input.plannedFamilies) ||
        input.plannedFormats.length > 6 || input.plannedFamilies.length > 0 ||
        input.plannedFormats.some((type) => !["single_best", "select_all", "select_n"].includes(type)) ||
        input.plannedFamilies.some((family) => !QUESTION_FAMILIES.includes(family as typeof QUESTION_FAMILIES[number]))))) {
    throw new AppError(400, "Invalid whole-PDF processing segment.");
  }
  if (input.kind === "summary") {
    try { summaryProfile(input.summaryProfile); } catch { throw new AppError(400, "Choose a valid summary style."); }
  }
  if (input.quizStudyGuide !== undefined && (input.kind !== "quiz" || !validQuizStudyGuide(input.quizStudyGuide)))
    throw new AppError(400, "Ngữ cảnh mục tiêu và dạng bài ôn tập không hợp lệ.");
  if (input.repair !== undefined && (input.kind !== "quiz" || !Number.isInteger(input.repair?.round) ||
      input.repair.round < 1 || input.repair.round > 3 || !input.repair.base?.map ||
      typeof input.repair.base.signature !== "string")) throw new AppError(400, "Invalid quiz repair request.");
  if (input.understanding && (input.understanding.schema !== 1 || !Array.isArray(input.understanding.cues) ||
      input.understanding.cues.length > 12 || typeof input.understanding.clinicalOpportunity !== "boolean" ||
      input.understanding.cues.some((cue) => !Number.isInteger(cue.page) || cue.page < input.startPage ||
        cue.page > input.endPage || !["definition", "classification", "relation", "condition", "clinical"].includes(cue.kind) ||
        typeof cue.excerpt !== "string" || cue.excerpt.length < 8 || cue.excerpt.length > 550 ||
        !input.text.includes(cue.excerpt)))) throw new AppError(400, "Invalid document understanding context.");
  try { return sourceWindow(input.text, input.startPage, input.endPage, input.boundaryContext, input.section); }
  catch (error) { throw new AppError(400, error instanceof Error ? error.message : "Invalid neighboring source context."); }
}

export function boundaryContextHash(context?: BoundaryContext): string | undefined {
  return context ? createHash("sha256").update(JSON.stringify({ version: 1,
    before: context.before && { page: context.before.page, text: context.before.text },
    after: context.after && { page: context.after.page, text: context.after.text } })).digest("hex") : undefined;
}

function understandingHash(understanding?: DocumentUnderstandingChunk): string | undefined {
  return understanding ? createHash("sha256").update(JSON.stringify(understanding)).digest("hex") : undefined;
}

function mapIdentity(input: ChunkInput, textHash: string, executionPlan?: GenerationOperation["executionPlan"]): string {
  return createHash("sha256").update(JSON.stringify({ operationId: input.operationId, textHash, rule: STUDY_RULE_VERSION, kind: input.kind,
    executionPlan,
    quizGenerationRevision: input.kind === "quiz" ? "2026-12-04-source-target-and-evidence-v1" : undefined,
    summarySelectionRevision: input.kind === "summary" ?
      (/^(?:mục tiêu(?: học tập)?|sau khi học xong\b|sau bài học\b)/imu.test(input.text)
        ? "2026-11-30-list-units-11" : "2026-11-30-list-units-10") : undefined,
    section: input.section, summaryProfile: input.summaryProfile, wordTarget: input.wordTarget,
    evidenceMode: input.evidenceMode || "pdf",
    assessmentWorkVersion: input.assessmentWorkVersion,
    summaryWorkVersion: input.summaryWorkVersion,
    summaryExecution: input.summaryWorkVersion ? aiExecutionPolicy().stream : undefined,
    assessmentExecution: input.assessmentWorkVersion ?
      { reasoning: process.env.MARGIN_ASSESSMENT_REASONING?.trim().toLowerCase() || "auto", stream: aiExecutionPolicy().stream } : undefined,
    plannedFormats: input.plannedFormats, plannedFamilies: input.plannedFamilies,
    chunkCount: input.chunkCount, pageCount: input.pageCount, startPage: input.startPage, endPage: input.endPage,
    objectives: input.objectives, excluded: input.excluded, planSignature: input.learningPlan?.signature,
    boundaryContextHash: boundaryContextHash(input.boundaryContext),
    understandingHash: understandingHash(input.understanding), semanticRef: input.semanticRef,
    quizStudyGuide: input.quizStudyGuide })).digest("hex").slice(0, 20);
}

function chunkMapName(input: ChunkInput, textHash: string, executionPlan?: GenerationOperation["executionPlan"]) {
  return `map-v3-${input.kind}-${input.documentId}-${input.sourceMd5}-${input.requestedCount}-${input.chunkIndex}-${mapIdentity(input, textHash, executionPlan)}.json`;
}


export async function processChunk(principal: AiPrincipal, input: ChunkInput, signal?: AbortSignal): Promise<ChunkResult> {
  let window = validChunk(input);
  const adaptive = input.assessmentWorkVersion === ASSESSMENT_WORK_VERSION;
  const grounded = input.summaryWorkVersion === SUMMARY_WORK_VERSION;
  const sourceText = input.text.replace(/^Page \d+\n/gm, "")
    .replace(/\[(?:No extractable text|Excluded from learning input[^\]]*)\]/gu, "").trim();
  const readableCharacters = sourceText.split(/\n{2,}/u).reduce((sum, page) => sum + page.trim().length, 0);
  const { accessToken, sub } = principal;
  const operation = await generationOperation(sub, accessToken, { id: input.operationId, documentId: input.documentId,
    sourceMd5: input.sourceMd5, kind: input.kind });
  requireAcademicProfile(operation);
  const executionPlan = operation?.executionPlan;
  const budget = operation.quizBudget;
  if (operation.quizProfile === BOUNDED_QUIZ_PROFILE && !budget)
    throw new AppError(409, "Không tìm thấy ngân sách đã lưu cho phiên này.");
  if (!budget && input.chunkCount > 160) throw new AppError(400, "Tài liệu vượt phạm vi xử lý hiện tại.");
  const slotLimit = budget ? boundedRangeLimit(budget, input) : undefined;
  const combined = isNemotronLearningPlan(executionPlan);
  const coveredQuiz = input.kind === "quiz" && executionPlan === NEMOTRON_QUIZ_COVERAGE_PLAN;
  if (coveredQuiz && input.boundaryContext)
    window = sourceWindow(input.text, input.startPage, input.endPage, input.boundaryContext, input.section, true);
  if (input.quizStudyGuide !== undefined && !coveredQuiz)
    throw new AppError(409, "Lượt này không dùng ngữ cảnh mục tiêu của quy trình trắc nghiệm mới.");
  if ((adaptive || grounded) && input.section.role !== "front_matter" &&
      ((!combined && readableCharacters >= 40 && !input.semanticRef) || (input.excluded && readableCharacters > 0)))
    throw new AppError(400, "Phần học tập cần bản hiểu tài liệu khớp nguồn.");
  if (input.kind === "quiz" && !adaptive && (input.objectives || input.learningPlan || JSON.stringify(input.plannedFormats) !==
      JSON.stringify(sectionQuestionFormats(input.text, input.excluded || input.section.role === "front_matter", input.understanding)))) {
    throw new AppError(400, "Phân bổ câu hỏi không khớp nội dung phần nguồn. Mở lại tài liệu để tiếp tục.");
  }
  if (combined && (input.semanticRef || (!adaptive && !grounded)))
    throw new AppError(409, "Mở lại Margin để tiếp tục với đúng cấu hình của lượt này.");
  const indexed = operation?.understandingFormat === SOURCE_SPAN_FORMAT;
  if (indexed && !adaptive && !grounded)
    throw new AppError(409, "Mở lại Margin để dùng đúng quy trình tạo học liệu của lượt này.");
  if (!indexed && adaptive && input.boundaryContext)
    throw new AppError(400, "Phiên trắc nghiệm này không dùng đoạn nối của lượt mới.");
  const library = operation.knowledge ? await loadKnowledge(principal, input, operation.knowledge) : undefined;
  if (!library) {
    await getDocumentRecord(accessToken, input.documentId);
    const file = await checkedPdf(accessToken, input.documentId);
    if (file.md5Checksum !== input.sourceMd5) throw new AppError(409, "PDF changed during processing. Reopen it and start again.");
  }
  const semantic = input.semanticRef ? await loadSemantic(principal, input.semanticRef, {
    operationId: input.operationId, documentId: input.documentId, sourceMd5: input.sourceMd5,
    section: input.section, startPage: input.startPage, endPage: input.endPage,
    kind: input.kind, exactText: adaptive || grounded ? input.text : undefined,
    ...(indexed ? { catalogSource: window.text } : {}) }) : undefined;
  if (indexed && semantic && (semantic.format !== SOURCE_SPAN_FORMAT || !semantic.targets.length))
    throw new AppError(409, "Phần học này chưa có bản hiểu khớp đoạn nguồn và phiên tạo.");
  const textHash = createHash("sha256").update(input.text).digest("hex");
  let contextHash = boundaryContextHash(input.boundaryContext);
  const knowledgeHash = input.semanticRef
    ? createHash("sha256").update(JSON.stringify({ lexical: input.understanding,
      semanticRef: input.semanticRef, semantic })).digest("hex")
    : understandingHash(input.understanding);
  let baseName = chunkMapName(input, textHash, executionPlan);
  const checkSaved = (previous: SignedMap): SignedMap => {
    const map = previous.map;
    if (!verifyMap(map, previous.signature) || map.schema !== 3 || map.subject !== sub || map.operationId !== input.operationId ||
        map.textHash !== textHash || map.boundaryContextHash !== contextHash ||
        map.understandingHash !== knowledgeHash || map.ruleVersion !== STUDY_RULE_VERSION || map.executionPlan !== executionPlan ||
        map.kind !== input.kind || map.documentId !== input.documentId || map.sourceMd5 !== input.sourceMd5 ||
        map.chunkIndex !== input.chunkIndex || map.chunkCount !== input.chunkCount ||
        map.startPage !== input.startPage || map.endPage !== input.endPage || map.pageCount !== input.pageCount ||
        map.requestedCount !== input.requestedCount || map.summaryProfile !== input.summaryProfile ||
        map.assessmentWorkVersion !== input.assessmentWorkVersion ||
        map.summaryWorkVersion !== input.summaryWorkVersion ||
        (map.evidenceMode || "pdf") !== (input.evidenceMode || "pdf") || map.wordTarget !== input.wordTarget ||
        !isDeepStrictEqual(map.section, input.section) ||
        JSON.stringify(map.plannedFormats || []) !== JSON.stringify(input.plannedFormats || []) ||
        JSON.stringify(map.plannedFamilies || []) !== JSON.stringify(input.plannedFamilies || []) ||
        JSON.stringify(map.emptyPages) !== JSON.stringify([...new Set(input.emptyPages)].sort((a, b) => a - b))) {
      throw new AppError(502, "Saved processing segment failed integrity validation.");
    }
    if (budget) checkBoundedMap(budget, map);
    names.set(previous,revisionName(map.segmentRetry?.revision || 0));
    return previous;
  };
  const revisionName = (revision: number) => revision ? baseName.replace(/\.json$/, `-resume-${revision}.json`) : baseName;
  let previous = await getMap(accessToken, baseName);
  if (!previous && grounded && !indexed && input.boundaryContext) {
    const legacy = { ...input, boundaryContext: undefined };
    const legacyName = chunkMapName(legacy, textHash);
    previous = await getMap(accessToken, legacyName);
    if (previous) {
      baseName = legacyName;
      contextHash = undefined;
      window = validChunk(legacy);
    }
  }
  let revision = 0;
  let replay = false;
  const reviewContinuingQuiz = (map: MapRecord) => {
    const flagged = new Set<string>();
    const polished = new Map<string, QuizQuestionV2>();
    if (!coveredQuiz || budget || !map.quizBlueprint?.length) return { flagged, polished };
    const catalog = sourceCatalog(window.text, { startPage: window.coreStartPage, endPage: window.coreEndPage }, true);
    const clinical = quizAssessmentSkills(window.coreText, true).clinical;
    const bound = new Set(clinical ? map.quizBlueprint.filter((item) => sourcePulpCase(item, catalog.spans)).map(({ id }) => id) : []);
    for (const item of map.questions || []) {
      if (!("id" in item)) continue;
      const explanation = polishMedicalTypography(item.explanation);
      const optionExplanations = item.optionExplanations.map(polishMedicalTypography);
      const current = { ...item, explanation, optionExplanations };
      if (quizTextIssue(current, window.text, clinical, !!item.objectiveId && bound.has(item.objectiveId))) flagged.add(item.id);
      else if (explanation !== item.explanation || optionExplanations.some((value, index) => value !== item.optionExplanations[index])) {
        polished.set(item.id, current);
      }
    }
    return { flagged, polished };
  };
  let flaggedQuestions = new Set<string>();
  let polishedQuestions = new Map<string, QuizQuestionV2>();
  while (previous) {
    checkSaved(previous);
    if ((previous.map.segmentRetry?.revision || 0) !== revision)
      throw new AppError(502, "Saved processing segment has the wrong revision.");
    replay ||= !!input.resumeId && previous.map.segmentRetry?.requestId === input.resumeId;
    ({ flagged: flaggedQuestions, polished: polishedQuestions } = reviewContinuingQuiz(previous.map));
    if (budget && revision >= MAX_SEGMENT_RETRIES || !canResume(previous.map, slotLimit) &&
        !(revision < MAX_SEGMENT_RETRIES && (flaggedQuestions.size || polishedQuestions.size))) {
      return previous;
    }
    const next = await getMap(accessToken, revisionName(revision + 1));
    if (!next) break;
    previous = next;
    revision++;
  }
  if (previous) {
    if (!input.resumeId || replay || readableCharacters < 40 || input.excluded) return previous;
    revision++;
  }
  const name = revisionName(revision);
  const reviewOnly = input.reviewOnly === true;
  if (reviewOnly && (!operation.academicProfile || !coveredQuiz || !budget || !input.resumeId || revision !== 1 ||
      previous?.map.segmentStatus !== "partial" || previous.map.questions?.length || !previous.map.quizBlueprint?.length))
    throw new AppError(409, "Không thể kiểm lại phần đã lưu này.", "REVIEW_REPLAY_MISMATCH");
  // Rebuild the original inputs in their signed scope. Save the resulting
  // revision separately. No new authoring is allowed to reach the reviewer.
  const prior = reviewOnly ? undefined : previous?.map;
  const focusedTargets = prior && !budget ? focusedQuizTargets(prior) : [];
  const priorQuestions = (prior?.questions || []).map((item) => "id" in item ? polishedQuestions.get(item.id) || item : item);
  const retainedQuestions = priorQuestions.filter((item) => !("id" in item && flaggedQuestions.has(item.id)));
  const priorTargets = new Set(prior?.quizBlueprint?.map(({ id }) => id));
  const savedRepairItems = priorQuestions.filter((item): item is QuizQuestionV2 => "id" in item && flaggedQuestions.has(item.id) &&
    !!item.objectiveId && priorTargets.has(item.objectiveId) && !!item.sourceLocations?.some(({ spanId }) => spanId)).slice(0, 3);
  const targetedRepairs = new Set(savedRepairItems.map(({ id }) => id));
  const flightKey = JSON.stringify([sub, name]);
  const running = activeSegments.get(flightKey);
  if (running) return running;
  async function persistMap(map: MapRecord) {
    if (isReviewReplay()) throw new AppError(409, "Thiếu xác nhận của lượt kiểm cũ.", "REVIEW_REPLAY_MISMATCH");
    if (signal?.aborted) throw new AppError(499, "Processing stopped. Retry to reuse completed work.");
    if (budget) checkBoundedMap(budget, map);
    const signed = { map, signature: signMap(map) };
    const persistStarted = Date.now();
    await saveMap(accessToken, name, signed);
    const persisted = await getMap(accessToken, name);
    if (!persisted) throw new AppError(502, "Chưa xác nhận được phần học liệu đã lưu. Tiếp tục để dùng các bước đã đạt.");
    const checked = checkSaved(persisted);
    if (adaptive || grounded) console.info("ai_learning_persisted", { operationId: input.operationId, kind: input.kind,
      group: input.chunkIndex + 1, elapsedMs: Date.now() - persistStarted, status: map.segmentStatus || "complete" });
    return checked;
  }
  const work = withGenerationCheckpoints(driveCheckpointStore(principal, reviewOnly ? baseName : name, input.documentId, input.sourceMd5,
    input.operationId), async () => {
    if (prior && revision && input.resumeId && polishedQuestions.size && !flaggedQuestions.size && !canResume(prior)) {
      return persistMap({ ...prior, questions: priorQuestions, segmentRetry: { revision, requestId: input.resumeId } });
    }
    const disputedAges = conflictingAgeLines(input.text);
    const sourcePages = locatedSummaryLines(input.text, input.startPage);
    const disputedPages = [...new Set(disputedAges.map((number) => sourcePages[number - 1]?.page).filter((page): page is number => !!page))];
    const map: MapRecord = { schema: 3, assessmentWorkVersion: input.assessmentWorkVersion,
      ...(executionPlan ? { executionPlan } : {}),
      summaryWorkVersion: input.summaryWorkVersion,
      subject: sub, kind: input.kind, documentId: input.documentId,
      sourceMd5: input.sourceMd5, chunkIndex: input.chunkIndex, chunkCount: input.chunkCount,
      startPage: input.startPage, endPage: input.endPage, pageCount: input.pageCount,
      requestedCount: input.requestedCount, textHash, boundaryContextHash: contextHash,
      understandingHash: knowledgeHash,
      emptyPages: [...new Set(input.emptyPages)].sort((a, b) => a - b),
      ruleVersion: STUDY_RULE_VERSION, summaryProfile: input.summaryProfile, section: input.section,
      wordTarget: input.wordTarget, plannedFormats: input.plannedFormats, plannedFamilies: input.plannedFamilies,
      evidenceMode: input.evidenceMode || "pdf", operationId: input.operationId,
      retryWork: [],
      ...(prior?.focusedChoiceReviewVersion || prior?.quizBlueprint?.some(({ id, q, format }) =>
        focusedTargets.includes(id) && format === "select_all" && usesDirectExaminationScope(q))
        ? { focusedChoiceReviewVersion: 1 as const } : {}),
      ...(revision && input.resumeId ? { segmentRetry: { revision, requestId: input.resumeId } } : {}),
      planningLimitations: disputedPages.length ? [
        "Nguồn PDF trang " + disputedPages.join(", ") + " ghi hai mốc tuổi khác nhau cho cùng một sự kiện; không dùng chúng làm đáp án chắc chắn."
      ] : [] };
    if ((adaptive || grounded) && input.section.role !== "front_matter" && map.emptyPages.length) {
      map.segmentStatus = "partial";
      map.planningLimitations!.push(`Không đọc được chữ ở trang ${map.emptyPages.join(", ")} trong phần học.`);
    }
    if (semantic && input.kind === "quiz") map.objectives = semantic.targets.filter((target) => target.page >= input.startPage &&
      target.page <= input.endPage && !!target.sourceExcerpt && sourceContainsExcerptOnPage(input.text, target.page, target.sourceExcerpt))
      .map((target) => ({ id: target.id || semanticTargetId(target),
        concept: [target.concept, target.relation, target.condition].filter(Boolean).join(" · "),
        objective: target.assess, sourceExcerpt: target.sourceExcerpt!, family: "source_relation" }));
    const modelsUsed = new Set(prior?.modelsUsed);
    const evidence = !coveredQuiz && (combined || !adaptive) && input.evidenceMode === "research" && !input.excluded && sourceText.length >= 40
      ? await checkpointEvidence(() => retrieveAssessmentEvidence(sourceText,
        classifyStudyDomain(`${input.section.title}\n${sourceText}`), input.section.title)) : [];
    if (evidence.length) map.evidenceReferences = evidence.map(({ title, year, url, kind, reviewedAt, license, pmcid }) =>
      ({ title, year, url, kind, reviewedAt, license, pmcid }));
    if (input.section.role === "front_matter" || (input.excluded && !map.emptyPages.length)) {
      if (input.kind === "summary") map.digest = "[Nội dung ngoài phần học tập]";
      else map.questions = [];
    } else if (input.excluded || map.emptyPages.length === map.endPage - map.startPage + 1) {
      if (input.kind === "summary") map.digest = "Không trích xuất được chữ ở các trang này; chưa diễn giải hình ảnh hoặc bản quét.";
      else map.questions = [];
    } else if (readableCharacters < 40) {
      if (input.kind === "summary") map.digest = "Phần này có quá ít chữ trích xuất được để tóm tắt.";
      else map.questions = [];
      map.segmentStatus = "partial";
      map.planningLimitations!.push("Phần trang " + input.startPage + "–" + input.endPage + " thiếu nội dung đọc được.");
    } else if (combined) {
      const trace = { operationId: input.operationId, phase: input.kind === "quiz" ? "nemotron_quiz" : "nemotron_summary",
        part: input.chunkIndex + 1, pages: `${input.startPage}-${input.endPage}`, sourceCharacters: window.text.length };
      const started = Date.now();
      const learning = { kind: input.kind, section: input.section, window, wordTarget: input.wordTarget, disputedPages };
      const missing = revision ? prior?.summaryTargets?.map(t => t.relation).join(" ") ||
        prior?.quizBlueprint?.filter(t => !assessedObjectives(retainedQuestions).has(t.id)).map(t => t.k + " " + t.q).join(" ") ||
        prior?.academic?.unresolved.join(" ") : undefined;
      const context = library && !operation.academicProfile ? composeKnowledge(library.current, library.peers, {
        kind: input.kind, text: input.text, startPage: input.startPage, endPage: input.endPage, missing,
      }) : undefined;
      if (context?.status === "review") map.planningLimitations!.push(
        `Trang ${input.startPage}–${input.endPage} có đối chiếu cần xem lại hoặc không đủ chỗ giữ cả cụm bằng chứng.`);
      if (context?.selected.length) map.knowledgeRefs = context.selected;
      const newQuiz = coveredQuiz || input.kind === "quiz" && executionPlan === NEMOTRON_QUIZ_REPAIR_PLAN;
      const onModel = (model: string) => { modelsUsed.add(model); };
      type QuizOutput = Awaited<ReturnType<typeof generateQuizV5>>;
      const output = await withAiAdmission<(QuizOutput | Awaited<ReturnType<typeof generateNemotronWindow>>) &
      { savedRepair?: QuizOutput }>(principal, async (reserve) => {
        const clinicalTarget = budget?.academic?.clinicalTargets[input.chunkIndex] ?? 0;
        const academic = operation.academicProfile && library ? await buildAcademicBrief({
          principal, library, operation, input: learning, reserve, signal, onModel, missing, clinicalTarget,
        }) : undefined;
        const composedContext = academic?.brief.context || context?.prompt || undefined;
        if (academic) {
          map.knowledgeRefs = [...new Set([...(prior?.knowledgeRefs || []), ...academic.selected])];
          map.planningLimitations!.push(...academic.limitations.map(note => "Trang " + input.startPage + "–" + input.endPage + ". " + note));
          const notes = [...new Map([...(prior?.academic?.notes ?? []), ...academic.notes].map(note =>
            [JSON.stringify([note.url, note.support, note.agreement]), note])).values()];
          map.academic = { clinicalTarget, notes, drafted: prior?.academic?.drafted || 0,
            withheld: prior?.academic?.withheld || 0, unresolved: [] };
          if (academic.exam) {
            const { need, selected, receipts, reused } = academic.exam;
            map.academic.examSearch = { query: Object.values(need), matches: receipts, selected: selected?.id,
              outcome: academic.exam.outcome };
            console.info("ai_exam_search", { reused, matches: receipts.length, outcome: academic.exam.outcome });
          }
          map.evidenceReferences = notes.map(({ title, url, year, reviewedAt, kind, license, pmcid }) =>
            ({ title, url, year, reviewedAt, kind, license, pmcid }));
        }
        if (!newQuiz) return generateNemotronWindow(learning, {
           evidence, existing: prior?.questions || prior?.summaryBlocks || [], revision, executionPlan,
           verifySummary: operation.summaryVerification === 1, priorSummaryTargets: prior?.summaryTargets,
           academic: !!academic, composedContext, inventory: operation.sourceFormat === "layout-v2",
        }, reserve, signal, onModel);
        const quizCoverage = { prior: prior?.quizBlueprint, guide: input.quizStudyGuide,
          composedContext, academic: academic?.brief,
          optionQuotes: operation.quizEvidence === "option-quotes-v1",
          adaptive: operation.quizProfile === ADAPTIVE_QUIZ_PROFILE,
          ...(slotLimit ? { budget: { limit: slotLimit, range: input.chunkIndex } } : {}) };
        const savedRepair = savedRepairItems.length ? await generateQuizV5(learning, { evidence, existing: retainedQuestions,
          revision, coverage: { ...quizCoverage, repairItems: savedRepairItems } }, reserve, signal, onModel) : undefined;
        const verifiedRepairs = savedRepair?.questions.filter((item) => targetedRepairs.has(item.id)) ?? [];
        const existing = [...retainedQuestions, ...verifiedRepairs];
        const options = { evidence, existing, revision: reviewOnly ? 0 : revision, ...(coveredQuiz ? { coverage: quizCoverage } : {}) };
        if (!focusedTargets.length) {
          if (savedRepair && prior && !canResume(prior) && targetedRepairs.size === flaggedQuestions.size)
            return { ...savedRepair, questions: [], savedRepair };
          const result = await generateQuizV5(learning, options, reserve, signal, onModel);
          if (!academic || !map.academic) return { ...result, savedRepair };
          const priorities = [...new Set([...(prior?.academic?.unresolved || []),
            ...(input.quizStudyGuide?.objectives || []), ...academic.brief.focus,
            ...(result.unselectedScopes || [])])];
          const review = await reviewAcademicQuestions({ work: academic, pdf: window.text,
            retained: existing.map(q => "id" in q ? { ...q, id: "saved-" + q.id } : q),
            questions: result.questions, independent: result.independent, priorities, reserve, signal, onModel,
            repair: (items, feedback) => generateQuizV5(learning, {
              ...options, coverage: { ...quizCoverage, prior: result.quizBlueprint, repairItems: items, academicRepair: feedback },
            }, reserve, signal, onModel),
          });
          if (review.challengeUnavailable)
            map.planningLimitations!.push("Chưa nhận được phản biện bổ sung. Bản sửa vẫn phải qua kiểm tra độc lập.");
          map.academic.drafted += result.quizStages.draft;
          map.academic.chapterGoals = input.quizStudyGuide?.objectives || [];
          map.academic.priorityCoverage = [...prior?.academic?.priorityCoverage || [], ...review.priorityCoverage];
          if (review.substitution && clinicalTarget > 0) {
            map.academic.substitution = review.substitution;
            const reason = review.substitution.reason === "foundational" ? "ưu tiên kiến thức nền" : "thiếu dữ kiện phân biệt";
            map.planningLimitations!.push("Trang " + input.startPage + "–" + input.endPage + " có thể giảm số ca vì " + reason + ". " + review.substitution.quote);
          }
          const pattern = academic.exam?.selected;
          const questions = pattern ? review.questions.flatMap(item => creditExamDesign(item, pattern) ?? []) : review.questions;
          const excluded = review.questions.length - questions.length;
          if (excluded) map.planningLimitations!.push(
            `Trang ${input.startPage}–${input.endPage} có ${excluded} câu cần xem lại tính nguyên bản hoặc dung lượng dẫn nguồn.`);
          const withheld = review.withheld + excluded;
          map.academic.withheld += result.reviewWithheld + withheld;
          map.academic.unresolved = review.unresolved;
          return { ...result, questions, reviewWithheld: result.reviewWithheld + withheld,
            quizStages: { ...result.quizStages, admitted: { total: questions.length,
              multiple: questions.filter(q => q.responseType === "select_all").length,
              clinical: questions.filter(q => q.assessmentCategory === "clinical").length },
              repaired: questions.filter(q => q.verificationStatus === "repaired").length,
              countercheckHeld: withheld }, savedRepair };
        }
        // Keep checkpoint order stable across HTTP replays and don't replan this signed segment.
        const results: Awaited<ReturnType<typeof generateQuizV5>>[] = [];
        for (const [index, focus] of focusedTargets.entries()) {
          const previousAdditions = results.flatMap(({ questions }) => questions);
          const result = await generateQuizV5(learning, { ...options, coverage: { ...quizCoverage, focus },
            existing: [...existing, ...previousAdditions] }, reserve, signal, onModel);
          results.push({ ...result, questions: result.questions.filter(({ objectiveId }) => objectiveId === focus)
            .map((question) => ({ ...question, id: `${question.id}-${index + 1}` })) });
        }
        return { ...results[0], questions: results.flatMap(({ questions }) => questions), savedRepair,
          focusedOutcomes: results.map(({ questions, quizStages }, index) => ({
            target: focusedTargets[index], accepted: questions.length, draft: quizStages?.draft,
            normalized: quizStages?.normalized.total, blind: quizStages?.blind.total,
            repairSubmitted: quizStages?.repairSubmitted, repaired: quizStages?.repaired,
          })),
          recovered: results.some(({ recovered }) => recovered),
          conflictingStems: results.reduce((count, result) => count + result.conflictingStems, 0),
          omitted: results.reduce((count, result) => count + result.omitted, 0),
          reviewWithheld: results.reduce((count, result) => count + result.reviewWithheld, 0),
          reviewRebound: results.reduce((count, result) => count + result.reviewRebound, 0),
        };
      }, trace);
      const understanding = output.understanding;
      if (input.kind === "quiz") {
        const repairedItems = new Map(output.savedRepair?.questions.filter(({ id }) => targetedRepairs.has(id))
          .map((question) => [question.id, question]));
        const additions = output.questions.map((question) => ({ ...question, sectionId: input.section.id,
          id: revision ? `r${revision}-${question.id}` : question.id }));
        const replacements = new Map(additions.filter(({ objectiveId }) => !!objectiveId).map((question) => [question.objectiveId!, question]));
        const placed = new Set<string>();
        let flaggedReplaced = 0;
        const preserved = priorQuestions.flatMap<QuizQuestion>((item) => {
          if (!("id" in item)) return [item];
          const flagged = flaggedQuestions.has(item.id);
          const repaired = repairedItems.get(item.id);
          if (repaired && item.objectiveId === repaired.objectiveId) {
            flaggedReplaced++;
            return [{ ...repaired, sectionId: item.sectionId }];
          }
          const replacement = flagged && !targetedRepairs.has(item.id) && item.objectiveId ? replacements.get(item.objectiveId) :
            coveredQuiz && !item.objectiveId ? additions.find((question) => completesQuizTaskCoverage(item, question)) : undefined;
          if (!replacement || placed.has(replacement.id)) return flagged ? [] : [item];
          placed.add(replacement.id);
          if (flagged) flaggedReplaced++;
          return [{ ...replacement, id: item.id }];
        });
        map.questions = [...preserved, ...additions.filter(({ id }) => !placed.has(id))];
        if (flaggedQuestions.size) {
          map.planningLimitations!.push(`Trang ${input.startPage}–${input.endPage} có ${flaggedQuestions.size} câu cũ cần kiểm lại. Đã giữ ${flaggedReplaced} câu sửa đạt.`);
          if (flaggedReplaced < flaggedQuestions.size) {
            map.segmentStatus = "partial";
            map.planningLimitations!.push(`Trang ${input.startPage}–${input.endPage} còn ${flaggedQuestions.size - flaggedReplaced} câu lỗi cần đánh giá lại. Bản lưu trước vẫn có thể mở.`);
          }
        }
        map.objectives = [...new Map([...(prior?.objectives || []), ...(understanding?.targets || []).map((target) => ({
          id: target.id || semanticTargetId(target), concept: [target.concept, target.condition].filter(Boolean).join(" · "),
          objective: target.assess, sourceExcerpt: target.sourceExcerpt!, family: "source_relation",
        }))].map((objective) => [objective.id, objective])).values()];
      } else {
        if ("summaryTargets" in output && output.summaryTargets?.length) map.summaryTargets = output.summaryTargets;
        const reviewedPrior = "retainedSummaryBlocks" in output ? output.retainedSummaryBlocks : undefined;
        map.summaryBlocks = assembleStudySummary([input.section], [{ ...map,
          summaryBlocks: [...(reviewedPrior ?? prior?.summaryBlocks ?? []), ...output.blocks] }])[0].blocks;
        map.digest = renderSummaryBlocks(map.summaryBlocks) || "Phần này chưa có đoạn tóm tắt gắn được với nguồn PDF.";
      }
      map.evidenceReferences = [...new Map([...(prior?.evidenceReferences || []), ...(map.evidenceReferences || [])]
        .map((reference) => [reference.url, reference])).values()];
      const accepted = input.kind === "quiz" ? map.questions!.length : map.summaryBlocks!.length;
      if (output.recovered || !accepted || output.conflictingStems || (!newQuiz && output.reviewWithheld && !revision)) {
        map.segmentStatus = "partial";
        map.retryWork!.push("nemotron-window");
        map.planningLimitations!.push(`Trang ${input.startPage}–${input.endPage} có phần chưa tạo đủ học liệu có nguồn.`);
      }
      if (output.omitted) map.planningLimitations!.push(`Trang ${input.startPage}–${input.endPage} đã bỏ ${output.omitted} mục thiếu cấu trúc hoặc dẫn chứng.`);
      if (input.kind === "summary" && operation.summaryVerification && "uncoveredTargets" in output)
        map.summaryUncovered = output.uncoveredTargets;
      if ("uncoveredTargets" in output && output.uncoveredTargets)
        map.planningLimitations!.push(`Trang ${input.startPage}–${input.endPage} còn ${output.uncoveredTargets} ý chính chưa được xác nhận trong tóm tắt.`);
      if (output.conflictingStems) map.planningLimitations!.push(`Trang ${input.startPage}–${input.endPage} có ${output.conflictingStems} nhóm câu được đánh dấu đáp án khác nhau.`);
      if (output.reviewWithheld) map.planningLimitations!.push(`Trang ${input.startPage}–${input.endPage} bỏ ${output.reviewWithheld} câu vì chưa xác nhận được đáp án hoặc tiền đề.`);
      if (coveredQuiz) {
        const current = "quizBlueprint" in output ? output.quizBlueprint ?? [] : [];
        const persisted = new Map(prior?.quizBlueprint?.map((task) => [task.id, task]));
        const settled = assessedObjectives(retainedQuestions);
        for (const task of current) {
          const previous = persisted.get(task.id);
          if (!previous || !settled.has(task.id)) persisted.set(task.id, task);
          else if (previous.priority !== "essential" && task.priority === "essential") {
            persisted.set(task.id, { ...previous, priority: "essential" });
          }
        }
        const blueprint = [...persisted.values()];
        map.quizBlueprint = blueprint;
        const unselected = "unselectedScopes" in output ? output.unselectedScopes : undefined;
        if (slotLimit && unselected?.length) {
          map.planningLimitations!.push(`Trang ${input.startPage}–${input.endPage} chưa chọn đích riêng cho ${unselected.join("; ")}.`);
        }
        const unplanned = "unplannedManagement" in output ? output.unplannedManagement : undefined;
        if (unplanned?.length) {
          map.segmentStatus = "partial";
          map.retryWork!.push("quiz-blueprint");
          map.planningLimitations!.push(`Trang ${input.startPage}–${input.endPage} chưa lập được câu hỏi có nguồn cho: ${unplanned.join("; ")}.`);
        }
        const coverage = educationalCoverage(blueprint, map.questions || [], false);
        if (coverage.status === "incomplete" || !!slotLimit && coverage.covered < slotLimit) {
          map.segmentStatus = "partial";
          if (!unplanned?.length && (!coverage.planned || slotLimit && blueprint.length < slotLimit)) {
            map.retryWork!.push("quiz-blueprint");
          }
          if (!coverage.planned) {
            map.planningLimitations!.push(`Trang ${input.startPage}–${input.endPage} chưa xác lập được đích học có nguồn.`);
          } else {
            map.retryWork!.push(...coverage.remaining.map(({ id }) => `quiz-opportunity:${id}`));
            map.planningLimitations!.push(`Trang ${input.startPage}–${input.endPage} còn ${slotLimit ? slotLimit - coverage.covered : coverage.remaining.length} suất đánh giá chưa có câu đạt.`);
          }
        }
      } else if (newQuiz && understanding?.targets.length) {
        const assessed = assessedObjectives(map.questions || []);
        const gaps = understanding.targets.filter(({ id }) => !id || !assessed.has(id));
        if (gaps.length) map.planningLimitations!.push(`Trang ${input.startPage}–${input.endPage} còn ${gaps.length} mục tiêu chưa có câu đã kiểm tra.`);
      }
      map.planningLimitations!.push(...(understanding?.limitations || []).map((message) =>
        `Trang ${input.startPage}–${input.endPage} · ${message}`));
      console.info("ai_nemotron_integrated", { ...trace, elapsedMs: Date.now() - started, accepted,
        targets: understanding?.targets.length || 0, omitted: output.omitted, reviewWithheld: output.reviewWithheld,
        reviewRebound: output.reviewRebound, incomplete: !!map.retryWork?.length,
        ...(output.savedRepair ? { savedRepair: { selected: savedRepairItems.length,
          admitted: output.savedRepair.questions.length, stages: output.savedRepair.quizStages } } : {}),
        ...("focusedOutcomes" in output ? { focusedTargets: focusedTargets.length, focusedOutcomes: output.focusedOutcomes } :
          "quizStages" in output ? { quizStages: output.quizStages } : {}) });
    } else if (input.kind === "summary") {
      try {
        const trace = { operationId: input.operationId, phase: grounded ? "summary_synthesis" : "summary_segment",
          part: input.chunkIndex + 1, pages: `${input.startPage}-${input.endPage}`, sourceCharacters: window.text.length };
        if (grounded && semantic) {
          const started = Date.now();
          const output = await withAiAdmission(principal, (reserve) => generateSummaryWork(window.text,
            input.section, input.wordTarget!, semantic, disputedPages, reserve, signal, (model) => modelsUsed.add(model),
            prior?.summaryBlocks, window), trace);
          map.summaryBlocks = assembleStudySummary([input.section], [{ ...map,
            summaryBlocks: [...(prior?.summaryBlocks || []), ...output.blocks] }])[0].blocks
            .sort((a, b) => a.sources[0].page - b.sources[0].page || a.sources[0].blockId.localeCompare(b.sources[0].blockId, "en", { numeric: true }));
          map.digest = renderSummaryBlocks(map.summaryBlocks);
          if (output.recovered || output.omitted) {
            map.segmentStatus = "partial";
            map.retryWork!.push("summary");
            map.planningLimitations!.push(`Tóm tắt trang ${input.startPage}–${input.endPage} giữ các đoạn hoàn chỉnh có nguồn đọc được.`);
          }
          if (semantic.limitations.length)
            map.planningLimitations!.push(...semantic.limitations.map((message) =>
              `Trang ${input.startPage}–${input.endPage}: ${message}`));
          console.info("ai_summary_integrated", { ...trace, elapsedMs: Date.now() - started,
            accepted: map.summaryBlocks.length, omitted: output.omitted, incomplete: !!map.retryWork?.length });
        } else {
          map.digest = await withAiAdmission(principal, (reserve) => generateModelSummary(window.text,
            input.section.title, input.wordTarget!, reserve, signal, (model) => modelsUsed.add(model),
            window.hasContext ? window : undefined, evidence, input.understanding), trace);
        }
      } catch (error) {
        if (!(error instanceof AppError) || error.code !== "SUMMARY_OUTPUT_UNUSABLE") throw error;
        map.summaryBlocks = prior?.summaryBlocks;
        map.digest = prior?.digest || "Phần trang này chưa tạo được tóm tắt có thể lưu; hãy đối chiếu PDF.";
        map.segmentStatus = "partial";
        map.retryWork!.push("summary");
        map.planningLimitations!.push("Phần trang " + input.startPage + "–" + input.endPage + " chưa tạo được tóm tắt.");
      }
    } else if (adaptive && semantic) {
      const planned = constructAssessmentWork(input.text, semantic, window, operation?.quizPlan);
      const pending = prior?.retryWork ? planned.filter((task) => prior.retryWork!.includes(task.id)) : planned;
      const started = Date.now();
      console.info("ai_assessment_work", { operationId: input.operationId, group: input.chunkIndex + 1,
        pages: `${input.startPage}-${input.endPage}`, targets: semantic.targets.length, tasks: planned.length, quizPlan: operation?.quizPlan,
        assigned: planned.reduce((sum, task) => sum + task.understanding.targets.length, 0) });
      // Each independent brief owns its checkpoint and fresh inference
      // allowance. Retrying a group replays successful siblings by wire hash.
      const runTask = (task: (typeof pending)[number]) => withGenerationCheckpoints(
        driveCheckpointStore(principal, `${name}:${task.id}`, input.documentId, input.sourceMd5, input.operationId),
        async () => {
          const readyAt = Date.now();
          const sources = input.evidenceMode === "research" && task.mode === "clinical"
            ? await checkpointEvidence(() => retrieveOpportunityEvidence(task.understanding.targets)) : [];
          console.info("ai_assessment_ready", { operationId: input.operationId, task: task.id, mode: task.mode,
            preparationMs: Date.now() - readyAt, sources: sources.length, sourceCharacters: task.source.length });
          try {
            const result = await withAiAdmission(principal, (reserve) => generateModelQuestions(task.source,
              input.section.title, task.suggestedQuestions, task.startPage, task.endPage, reserve, signal,
              (model) => modelsUsed.add(model), undefined, sources, undefined, task.understanding, task,
              prior?.questions?.filter((question) => "id" in question && question.id.startsWith(`${task.id}-`))),
              { operationId: input.operationId, phase: "assessment_task", taskId: task.id,
                pages: `${task.startPage}-${task.endPage}`, sourceCharacters: task.source.length,
                suggestedQuestions: task.suggestedQuestions, estimatedOutputTokens: task.estimatedOutputTokens });
            return { task, sources, result };
          } catch (error) {
            if (!(error instanceof AppError) || !["QUIZ_OUTPUT_UNUSABLE", "MODEL_OUTPUT_EXHAUSTED"].includes(error.code || "")) throw error;
            return { task, sources, result: undefined };
          }
        });
      const results: PromiseSettledResult<Awaited<ReturnType<typeof runTask>>>[] = [];
      if (operation?.quizPlan) {
        // Keep at most one brief per group in the provider queue. Other
        // groups can advance while this one's accepted drafts are saved.
        for (const task of pending) {
          const [result] = await Promise.allSettled([runTask(task)]);
          results.push(result);
          if (result.status === "rejected" && !(result.reason instanceof GenerationContinuation)) break;
        }
      } else results.push(...await Promise.allSettled(pending.map(runTask)));
      const failures = results.flatMap((row) => row.status === "rejected" ? [row.reason] : []);
      if (failures.length) throw failures.find((error) => !(error instanceof GenerationContinuation)) ?? failures[0];
      const completed = results.flatMap((row) => row.status === "fulfilled" ? [row.value] : []);
      const additions = completed.flatMap(({ result, task }) => (result?.questions || []).map((question) =>
        ({ ...question, id: `${task.id}-${revision ? `r${revision}-` : ""}${question.id}`, sectionId: input.section.id })));
      map.questions = selectUsefulQuestions([{ ...map, questions: [...(prior?.questions || []), ...additions] }]);
      const references = completed.flatMap(({ sources }) => sources)
        .map(({ title, year, url, kind, reviewedAt, license, pmcid }) => ({ title, year, url, kind, reviewedAt, license, pmcid }));
      map.evidenceReferences = [...new Map([...(prior?.evidenceReferences || []), ...references]
        .map((reference) => [reference.url, reference])).values()];
      const incomplete = completed.filter(({ result }) => !result || (!result.questions.length && !result.settled) ||
        result.outputExhausted || result.recoveredStructure || result.needsContext || (result.omitted > 0 && !!result.uncoveredTargets?.length));
      const omitted = completed.reduce((sum, { result }) => sum + (result?.omitted || 0), 0);
      if (!planned.length || incomplete.length) {
        map.segmentStatus = "partial";
        map.retryWork!.push(...incomplete.map(({ task }) => task.id));
        map.planningLimitations!.push(`Phần trang ${input.startPage}–${input.endPage} có lượt chưa tạo đủ kết quả đọc được.`);
      }
      if (omitted) map.planningLimitations!.push(`Phần trang ${input.startPage}–${input.endPage} có ${omitted} câu thiếu cấu trúc hoặc dẫn chứng.`);
      if (semantic.limitations.length) map.planningLimitations!.push(...semantic.limitations.map((message) =>
        `Trang ${input.startPage}–${input.endPage}: ${message}`));
      console.info("ai_assessment_integrated", { operationId: input.operationId, group: input.chunkIndex + 1,
        elapsedMs: Date.now() - started, accepted: map.questions.length, omitted, incomplete: incomplete.length });
    } else if (input.plannedFormats?.length) {
      try {
        const result = await withAiAdmission(principal, (reserve) => generateModelQuestions(window.text,
          input.section.title, input.plannedFormats!.length, input.startPage, input.endPage, reserve, signal,
          (model) => modelsUsed.add(model), window.hasContext ? window : undefined, evidence, input.understanding, semantic),
          { operationId: input.operationId, phase: "quiz_section", part: input.chunkIndex + 1,
            pages: `${input.startPage}-${input.endPage}`, sourceCharacters: window.text.length,
            suggestedQuestions: input.plannedFormats!.length });
        map.questions = result.questions.map((question) => ({ ...question, sectionId: input.section.id }));
        if (!result.questions.length || result.outputExhausted || result.recoveredStructure) {
          map.segmentStatus = "partial";
          map.retryWork!.push("quiz");
        }
        if (result.outputExhausted) map.planningLimitations!.push("Phần trang " + input.startPage + "–" + input.endPage +
          " chỉ giữ câu hỏi hoàn chỉnh trước khi AI hết dung lượng trả lời; phần này cần bổ sung.");
        if (result.recoveredStructure) map.planningLimitations!.push("Phần trang " + input.startPage + "–" + input.endPage +
          " giữ các câu có JSON hoàn chỉnh từ một phản hồi bị cắt hoặc sai cấu trúc.");
        if (result.omitted) {
          map.planningLimitations!.push("Phần trang " + input.startPage + "–" + input.endPage +
            " giữ " + result.questions.length + " câu hỏi; loại " + result.omitted +
            " câu không đủ cấu trúc hoặc chứng cứ.");
        }
      } catch (error) {
        if (!(error instanceof AppError) || error.code !== "QUIZ_OUTPUT_UNUSABLE") throw error;
        map.questions = [];
        map.segmentStatus = "partial";
        map.retryWork!.push("quiz");
        map.planningLimitations!.push("Phần trang " + input.startPage + "–" + input.endPage + " chưa tạo được câu hỏi.");
      }
    } else map.questions = [];
    if (modelsUsed.size) map.modelsUsed = [...modelsUsed];
    return persistMap(map);
  }, undefined, !!operation.academicProfile, reviewOnly).catch((error: unknown) => {
    if (coveredQuiz && (focusedTargets.length || savedRepairItems.length) && error instanceof GenerationContinuation) return {
      pending: true as const, stage: error.message, focusedTargets: focusedTargets.length,
      // Saved-item repair can precede recovery of missing assessment targets.
      maxRequests: QUIZ_COVERAGE_CONTINUATION_STEPS * Math.max(1, focusedTargets.length) +
        (slotLimit ? 1 : 0) + (savedRepairItems.length ? 6 : 0),
    };
    throw error;
  });
  activeSegments.set(flightKey, work);
  try { return await work; }
  finally { activeSegments.delete(flightKey); }
}
export type FinalizeInput = {
  kind: "summary" | "quiz";
  operationId: string;
  documentId: string;
  sourceMd5: string;
  requestedCount: number;
  assessmentWorkVersion?: string;
  summaryWorkVersion?: string;
  summaryProfile?: SummaryProfile;
  evidenceMode?: EvidenceMode;
  partial?: boolean;
  maps: SignedMap[];
};

export async function finalize(principal: AiPrincipal, input: FinalizeInput, wire=false) {
  const { accessToken, sub } = principal;
  if (!input || !["summary", "quiz"].includes(input.kind) || !operationPattern.test(input.operationId || "") ||
      typeof input.documentId !== "string" || typeof input.sourceMd5 !== "string" ||
      !/^[a-f0-9]{32}$/i.test(input.sourceMd5) || !Array.isArray(input.maps) ||
      input.maps.length < 1 || input.maps.length > MAX_BOUNDED_QUIZ_ITEMS ||
      (input.evidenceMode !== undefined && !["pdf", "research"].includes(input.evidenceMode)) ||
      (input.kind === "summary" && input.requestedCount !== 0) ||
      (input.assessmentWorkVersion !== undefined && (input.kind !== "quiz" ||
        input.assessmentWorkVersion !== ASSESSMENT_WORK_VERSION || input.requestedCount !== 0)) ||
      (input.summaryWorkVersion !== undefined && (input.kind !== "summary" ||
        input.summaryWorkVersion !== SUMMARY_WORK_VERSION || (input.evidenceMode && input.evidenceMode !== "pdf"))) ||
      (input.kind === "quiz" && !input.assessmentWorkVersion && !validQuizCount(input.requestedCount)) ||
      (input.partial !== undefined && typeof input.partial !== "boolean")) {
    throw new AppError(400, "Invalid whole-PDF completion request.");
  }
  if (input.kind === "summary") {
    try { summaryProfile(input.summaryProfile); } catch { throw new AppError(400, "Choose a valid summary style."); }
  }
  await getDocumentRecord(accessToken, input.documentId);
  const operation = await generationOperation(sub, accessToken, { id: input.operationId,
    documentId: input.documentId, sourceMd5: input.sourceMd5, kind: input.kind });
  const file = await checkedPdf(accessToken, input.documentId);
  if (file.md5Checksum !== input.sourceMd5) throw new AppError(409, "PDF changed during processing. Reopen it and start again.");
  requireAcademicProfile(operation);
  if (operation.knowledge) await loadKnowledge(principal, input, operation.knowledge);
  const budget = operation.quizBudget;
  if (operation.quizProfile === BOUNDED_QUIZ_PROFILE && !budget)
    throw new AppError(409, "Không tìm thấy ngân sách đã lưu cho phiên này.");
  if (!budget && input.maps.length > 160) throw new AppError(400, "Tài liệu vượt phạm vi xử lý hiện tại.");
  const internal = wire && input.kind==="quiz" ? await reopenSegments(principal,input.maps,input,budget?.limits) : input.maps;
  const submittedMaps = internal.map((item) => {
    if (!item || !item.map || typeof item.signature !== "string" || !verifyMap(item.map, item.signature)) {
      throw new AppError(400, "Processing result failed integrity validation.");
    }
    return item.map;
  }).sort((a, b) => a.chunkIndex - b.chunkIndex);
  const maps = budget ? completeBoundedRanges(budget, submittedMaps, operation, {
    ruleVersion: STUDY_RULE_VERSION, requestedCount: input.requestedCount,
    assessmentWorkVersion: input.assessmentWorkVersion, evidenceMode: input.evidenceMode,
  }, !!input.partial) : submittedMaps;
  const pageCount = maps[0].pageCount;
  const plannedChunkCount = maps[0].chunkCount;
  const coveredThroughPage = maps.at(-1)!.endPage;
  if ((!input.partial && (maps.length !== plannedChunkCount || coveredThroughPage !== pageCount)) ||
      (input.partial && maps.length >= plannedChunkCount) || maps[0].startPage !== 1) {
    throw new AppError(400, "PDF processing is incomplete.");
  }
  for (let index = 0; index < maps.length; index++) {
    const map = maps[index];
    if (map.schema !== 3 || map.ruleVersion !== STUDY_RULE_VERSION || map.subject !== sub || map.operationId !== input.operationId ||
        map.kind !== input.kind || map.documentId !== input.documentId || map.sourceMd5 !== input.sourceMd5 ||
        map.requestedCount !== input.requestedCount || map.summaryProfile !== input.summaryProfile ||
        map.assessmentWorkVersion !== input.assessmentWorkVersion ||
        map.summaryWorkVersion !== input.summaryWorkVersion || map.executionPlan !== operation?.executionPlan ||
        (map.evidenceMode || "pdf") !== (input.evidenceMode || "pdf") ||
        map.chunkIndex !== index || map.chunkCount !== plannedChunkCount || map.pageCount !== pageCount ||
        (index > 0 && map.startPage !== maps[index - 1].endPage + 1) ||
        !validSection(map.section, pageCount, map.startPage, map.endPage) ||
        map.emptyPages.some((page) => page < map.startPage || page > map.endPage)) {
      throw new AppError(400, "PDF processing coverage is inconsistent.");
    }
  }
  const emptyPages = [...new Set(maps.flatMap((map) => map.emptyPages))].sort((a, b) => a - b);
  if (emptyPages.length === pageCount) throw new AppError(422, "No readable PDF text was found. OCR is needed.");
  const sections: DocumentSection[] = [];
  const bySection = new Map<string, DocumentSection>();
  for (const map of maps) {
    const original = bySection.get(map.section!.id);
    const current = map.section!;
    if (original && (original.title !== current.title || original.startPage !== current.startPage ||
        original.endPage !== current.endPage || original.source !== current.source || original.role !== current.role))
      throw new AppError(400, "Các phần của cùng một bài không khớp cấu trúc PDF.");
    if (!original) { bySection.set(current.id, current); sections.push(current); }
  }
  for (let index = 0; index < sections.length; index++) {
    const section = sections[index];
    if (section.startPage !== (index ? sections[index - 1].endPage + 1 : 1) ||
        (index < sections.length - 1 && section.endPage !== sections[index + 1].startPage - 1) ||
        (index === sections.length - 1 && !input.partial && section.endPage !== pageCount)) {
      throw new AppError(400, "Document sections do not cover the full PDF.");
    }
  }
  const artifactSections = input.partial ? sections.map((section, index) =>
    index === sections.length - 1 ? { ...section, endPage: coveredThroughPage } : section) : sections;
  const usedModels = [...new Set(maps.flatMap((map) => map.modelsUsed || []))];
  const processingIncomplete = !!input.partial || maps.some((map) => map.segmentStatus === "partial");
  const resumable = !!input.partial || maps.some((map) => canResume(map, budget?.limits[map.chunkIndex]) &&
    (!budget || (map.segmentRetry?.revision || 0) < MAX_SEGMENT_RETRIES));
  const focusedRecoveryAvailable = !budget && maps.some((map) => focusedQuizTargets(map).length > 0);
  // A legacy partial plan with all planned tasks accepted could previously
  // have been published as exhausted with the same signed map fingerprint.
  const newlyResumable = budget && maps.some((map) => !map.retryWork?.length &&
    canResume(map, budget.limits[map.chunkIndex]) && !canResume(map));
  const focusedRecoveryUsed = maps.some((map) => map.executionPlan === NEMOTRON_QUIZ_COVERAGE_PLAN &&
    (map.segmentRetry?.revision || 0) > MAX_SEGMENT_RETRIES);
  const focusedChoiceReviewUsed = maps.some((map) => map.focusedChoiceReviewVersion);
  const publicationState = (incomplete: boolean) => {
    if (!incomplete) return { artifactKey: input.operationId, completion: "complete" as const };
    const fingerprint = signMap(maps).slice(0, 24);
    // The same legacy maps may have been saved as exhausted under the older policy.
    const suffix = focusedRecoveryAvailable ? ":focused" : newlyResumable ? ":unplanned" : "";
    return { artifactKey: `${input.operationId}:partial:${maps.length}:${fingerprint}${suffix}`, completion: "partial" as const, resumable };
  };
  const common = { schema: 2 as const, documentId: input.documentId, sourceMd5: input.sourceMd5,
    model: usedModels.join(" + ") || (isNemotronLearningPlan(operation?.executionPlan) ? NEMOTRON_MODEL : modelName()), modelsUsed: usedModels,
    pageCount, readablePages: (input.partial ? coveredThroughPage : pageCount) - emptyPages.length, emptyPages,
    chunkCount: maps.length, plannedChunkCount, coveredThroughPage, ruleVersion: STUDY_RULE_VERSION, sections: artifactSections,
    generation: { operationId: input.operationId, startedAt: operation.startedAt },
    ...(operation.academicProfile ? { professionalNotes: maps.flatMap(map => map.academic?.notes ?? []) } : {}),
    ...(operation.knowledge ? { knowledgeRefs: [...new Set(maps.flatMap(map => map.knowledgeRefs || []))] } : {}),
    learningObjectives: [...new Map(maps.flatMap((map) => map.objectives || [])
      .map((objective) => [objective.id, objective])).values()],
    planningLimitations: maps.flatMap((map) => map.planningLimitations || []),
    evidenceMode: input.evidenceMode || "pdf",
    evidenceReferences: [...new Map(maps.flatMap((map) => map.evidenceReferences || []).map((item) => [item.url, item])).values()] };
  if (input.kind === "summary") {
    const { artifactKey, ...publication } = publicationState(processingIncomplete);
    if (maps.some((map) => !map.digest)) throw new AppError(400, "Section summary is missing.");
    const studySections = input.summaryWorkVersion ? assembleStudySummary(artifactSections, maps) : undefined;
    if (studySections && !studySections.some((section) => section.blocks.length))
      throw new AppError(422, "Chưa có đoạn tóm tắt gắn với nguồn PDF để lưu.",
        resumable ? "SUMMARY_OUTPUT_UNUSABLE" : "GENERATION_NOT_RECOVERABLE");
    if (input.partial && !maps.some((map) => map.section?.role !== "front_matter" && map.digest &&
        map.digest !== "[Nội dung ngoài phần học tập]")) throw new AppError(422, "Chưa có phần tóm tắt hữu dụng để lưu.");
    const paragraphs = artifactSections.filter((section) => section.role !== "front_matter").map((section) => {
      const selectedMaps = maps.filter((map) => map.section!.id === section.id && map.digest !== "[Nội dung ngoài phần học tập]");
      const pieces: string[] = [];
      let selections: NonNullable<MapRecord["summarySelections"]> = [];
      const flush = () => { if (selections.length) { pieces.push(mergeSummarySelections(selections)); selections = []; } };
      if (studySections) {
        pieces.push(renderSummaryBlocks(studySections.find((item) => item.sectionId === section.id)?.blocks || []));
      } else {
        for (const map of selectedMaps) {
          if (map.summarySelections?.length) selections.push(...map.summarySelections);
          else { flush(); pieces.push(map.digest!.trim()); }
        }
      }
      flush();
      const content = pieces.join("\n\n");
      return `## ${section.title} · trang ${section.startPage}–${section.endPage}\n\n${content}`;
    });
    const note = emptyPages.length ? `\n\nKhông trích xuất được chữ ở ${emptyPages.length} trang: ${emptyPages.join(", ")}. Chưa diễn giải bản quét, sơ đồ và nội dung hình ảnh.` : "";
    const unfinished = input.partial ? `\n\nĐã xử lý tới trang ${coveredThroughPage}/${pageCount}; các trang sau chưa được tóm tắt.` : "";
    const text = `${paragraphs.join("\n\n")}\n\n${note}${unfinished}`.trim();
    const academicReview = operation.summaryVerification ? {
      considered: maps.reduce((sum, map) => sum + (map.summaryTargets?.length ?? 0), 0),
      unresolved: maps.reduce((sum, map) => sum + (map.summaryUncovered ?? 0), 0),
      unreviewed: maps.filter(map => map.section?.role !== "front_matter" && !map.summaryTargets?.length).length,
    } : undefined;
    return saveArtifact(accessToken, { ...common, ...publication, kind: "summary", summaryProfile: input.summaryProfile,
      ...(academicReview ? { academicReview } : {}),
      payload: { text, ...(studySections ? { studySections } : {}) } }, artifactKey);
  }
  const coveredQuiz = operation.executionPlan === NEMOTRON_QUIZ_COVERAGE_PLAN;
  const newQuiz = coveredQuiz || operation.executionPlan === NEMOTRON_QUIZ_REPAIR_PLAN;
  const groundedPublication = newQuiz || operation.executionPlan === NEMOTRON_QUIZ_QUALITY_PLAN ||
    !input.partial && (operation.quizPlan === QUIZ_PLAN_REVISION || isNemotronLearningPlan(operation.executionPlan));
  if (operation.academicProfile && maps.some(map => map.questions?.some(item =>
    !map.academic || !("assessmentCategory" in item) || (item.assessmentCategory === "clinical" &&
      (!item.professionalCheck || !map.academic.notes.some(note => note.url === item.professionalCheck?.url &&
        note.relationship === item.professionalCheck.contribution &&
        note.support.replace(/\s+/gu, " ").includes(item.professionalCheck.support.trim().replace(/\s+/gu, " ")))))))) {
    throw new AppError(422, "Có câu chưa hoàn tất đối chiếu chuyên môn.", "QUIZ_REVIEW_INCOMPLETE");
  }
  if (newQuiz && maps.some(({ questions }) => questions?.some((question) => !("verificationStatus" in question) ||
    (question.verificationStatus !== "verified" && question.verificationStatus !== "repaired") ||
    (question.assessmentCategory !== "theory" && question.assessmentCategory !== "clinical")))) {
    throw new AppError(422, "Có câu hỏi chưa hoàn thành kiểm tra. Hãy tiếp tục xử lý phần đã lưu.", "QUIZ_REVIEW_INCOMPLETE");
  }
  const { questions, conflictingStems } = groundedPublication
    ? selectQuizPublication(maps) : { questions: selectUsefulQuestions(maps), conflictingStems: 0 };
  if (!questions.length) throw new AppError(422,
    "Chưa tạo được câu hỏi có đáp án và nguồn có thể sử dụng. Các phần đã lưu vẫn được giữ.",
    resumable ? "QUIZ_NO_USABLE_ITEMS" : "GENERATION_NOT_RECOVERABLE");
  const included = new Set(questions);
  const assessedSectionIds = [...new Set(maps.filter((map) => map.questions?.some((question) =>
    !groundedPublication || included.has(question))).map((map) => map.section!.id))];
  if (conflictingStems) common.planningLimitations.push(`Đã bỏ ${conflictingStems} nhóm câu trùng nội dung và nguồn vì đáp án được đánh dấu khác nhau.`);
  let coverage = coveredQuiz
    ? educationalCoverage(maps.flatMap((map) => map.quizBlueprint || []), questions, processingIncomplete) : undefined;
  if (budget && coverage) {
    const counts = boundedCoverage(budget, maps, questions, budget.pageCount);
    if (questions.length > budget.total) throw new AppError(400, "Bộ câu vượt ngân sách đã lưu.");
    coverage = { ...coverage, budget: counts, status: counts.openSlots || questions.length < counts.minimum ||
      emptyPages.length ? "incomplete" : coverage.status };
  }
  const review = budget?.academic && operation.academicProfile ? assessmentReview(maps, questions, budget) : undefined;
  if (review?.unresolved.length && coverage) coverage.status = "incomplete";
  const { artifactKey, ...publication } = publicationState(processingIncomplete || coverage?.status === "incomplete");
  return saveArtifact(accessToken, { ...common, ...publication, kind: "quiz", assessedSectionIds,
    ...(coverage ? { educationalCoverage: coverage } : {}),
    ...(review ? { assessmentReview: review } : {}),
    ...(focusedRecoveryUsed && publication.completion === "partial" ? { focusedRecoveryUsed: true as const } : {}),
    ...(focusedChoiceReviewUsed ? { focusedChoiceReviewVersion: 1 as const } : {}),
    requestedQuestionCount: input.assessmentWorkVersion ? undefined : input.requestedCount,
    assessedObjectiveIds: [...assessedObjectives(questions)],
    payload: { questions } }, artifactKey);
}

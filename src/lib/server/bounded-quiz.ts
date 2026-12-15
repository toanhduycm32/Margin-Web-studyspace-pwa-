import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { allocateQuizBudget, quizBudgetOperationId, quizBudgetOperationIdentity, quizBudgetSourceIdentity,
  type QuizBudget, type QuizBudgetInput } from "../shared/quiz-budget";
import type { GenerationOperation, MapRecord, QuizQuestion } from "../shared/types";
import type { ChunkInput } from "./pipeline";
import { AppError } from "./errors";

const digest = (value: string) => createHash("sha256").update(value).digest("hex");

export function createBoundedQuiz(
  input: Pick<GenerationOperation, "id" | "documentId" | "sourceMd5">, source: QuizBudgetInput, academic = false,
) {
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu.test(input.id))
    throw new AppError(400, "Mã phiên lập ngân sách không hợp lệ.");
  let quizBudget: QuizBudget;
  try { quizBudget = allocateQuizBudget(source, academic); }
  catch { throw new AppError(400, "Phạm vi lập ngân sách không khớp cấu trúc PDF."); }
  if (!quizBudget.total) throw new AppError(422, "Chưa có đủ nội dung đọc được để lập ngân sách câu hỏi.");
  const id = quizBudgetOperationId(digest(quizBudgetOperationIdentity(input.id, input.documentId, input.sourceMd5, quizBudget)));
  return { id, quizBudget };
}

export function boundedRangeLimit(budget: QuizBudget, input: ChunkInput) {
  const range = budget.ranges[input.chunkIndex];
  const limit = budget.limits[input.chunkIndex];
  if (!range || !limit || input.chunkCount !== budget.ranges.length || input.pageCount !== budget.pageCount ||
      input.startPage !== range.startPage || input.endPage !== range.endPage || !!input.excluded !== range.excluded ||
      JSON.stringify(input.emptyPages) !== JSON.stringify(range.emptyPages) ||
      !isDeepStrictEqual(input.section, budget.sections[range.sectionIndex]) ||
      digest(quizBudgetSourceIdentity(input.text, input.boundaryContext, input.quizStudyGuide)) !== range.sourceHash) {
    throw new AppError(409, "Phần nguồn không khớp ngân sách câu hỏi đã lưu.", "QUIZ_SCOPE_MISMATCH");
  }
  return limit;
}

export function checkBoundedMap(budget: QuizBudget, map: MapRecord) {
  const index = map.chunkIndex;
  const range = budget.ranges[index];
  const limit = budget.limits[index];
  const tasks = (map.quizBlueprint || []).map(({ id }) => id);
  const slots = new Set(Array.from({ length: limit ?? 0 }, (_, slot) => `slot-${index + 1}-${slot + 1}`));
  const questions = (map.questions || []).map((question) => "objectiveId" in question ? question.objectiveId : undefined);
  if (!range || !limit || tasks.length > limit || new Set(tasks).size !== tasks.length ||
      tasks.some((id) => !slots.has(id)) || questions.length > limit || new Set(questions).size !== questions.length ||
      questions.some((id) => !id || !tasks.includes(id)) ||
      map.pageCount !== budget.pageCount || map.chunkCount !== budget.ranges.length ||
      range.startPage !== map.startPage || range.endPage !== map.endPage ||
      !isDeepStrictEqual(map.section, budget.sections[range.sectionIndex]) ||
      JSON.stringify(map.emptyPages) !== JSON.stringify(range.emptyPages)) {
    throw new AppError(400, "Học liệu không khớp các suất đánh giá đã được cấp.");
  }
}

export function completeBoundedRanges(budget: QuizBudget, submitted: MapRecord[], operation: GenerationOperation,
  protocol: Pick<MapRecord, "ruleVersion" | "requestedCount" | "assessmentWorkVersion" | "evidenceMode">, partial: boolean) {
  const supplied = new Map<number, MapRecord>();
  for (const map of submitted) {
    checkBoundedMap(budget, map);
    if (supplied.has(map.chunkIndex)) throw new AppError(400, "Phần xử lý trùng trong bản lưu.");
    supplied.set(map.chunkIndex, map);
  }
  const maps: MapRecord[] = [];
  for (const [index, range] of budget.ranges.entries()) {
    const actual = supplied.get(index);
    if (actual) { maps.push(actual); supplied.delete(index); continue; }
    if (budget.limits[index]) {
      if (partial) break;
      throw new AppError(400, "Một phần đã cấp suất vẫn chưa hoàn tất.");
    }
    maps.push({ ...protocol, schema: 3, subject: operation.subject, operationId: operation.id,
      kind: operation.kind, documentId: operation.documentId, sourceMd5: operation.sourceMd5, executionPlan: operation.executionPlan,
      section: budget.sections[range.sectionIndex], chunkIndex: index, chunkCount: budget.ranges.length,
      startPage: range.startPage, endPage: range.endPage, pageCount: budget.pageCount, textHash: range.sourceHash,
      emptyPages: range.emptyPages, questions: [] });
  }
  if (supplied.size) throw new AppError(400, "Bản lưu một phần phải giữ thứ tự của kế hoạch.");
  return maps;
}

export function boundedCoverage(budget: QuizBudget, maps: MapRecord[], questions: QuizQuestion[], inspectedPages: number) {
  const settled = new Set(questions.flatMap((q) => "objectiveId" in q && q.objectiveId ? [q.objectiveId] : []));
  const selectedRanges = budget.limits.filter(Boolean).length;
  return {
    allocated: budget.total, minimum: budget.minimum,
    sourceRanges: budget.ranges.reduce((n, range) => n + (range.parts?.length ?? 1), 0),
    plannedBatches: budget.ranges.length, selectedRanges,
    reviewedBatches: maps.filter(m => budget.limits[m.chunkIndex] && m.quizBlueprint?.length).length,
    selectedPages: budget.ranges.reduce((n, range, index) => n + (budget.limits[index] ?
      range.endPage - range.startPage + 1 - range.emptyPages.length : 0), 0),
    unselectedRanges: budget.ranges.filter((range, index) => !range.excluded && !budget.limits[index]).length,
    detectedSignals: new Set(budget.ranges.flatMap((range) => range.educationalSignals)).size,
    inspectedPages, openSlots: Math.max(0, budget.total - settled.size),
    unscheduledSlots: Math.max(0, budget.total - maps.reduce((sum, map) => sum + (map.quizBlueprint?.length || 0), 0)),
  };
}

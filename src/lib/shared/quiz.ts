import type { LegacyQuizQuestion, MapRecord, QuizQuestion, QuizQuestionV2, ResponseType } from "./types";
import { QUESTION_FAMILIES, classifyStudyDomain } from "./study-rules";
import { MAX_QUESTION_BYTES } from "./limits";

const normalized = (text: string) => text.trim().toLocaleLowerCase().replace(/\s+/g, " ");
export class AssessmentValidationError extends Error {}
export type DuplicateSlot = { chunkIndex: number; index: number };
export class AssessmentCountError extends Error {}
export class DuplicateAssessmentError extends Error {
  constructor(public slots: DuplicateSlot[]) { super("Repeated assessment items were generated. Retry the quiz."); }
}
export function questionTask(question: QuizQuestion): string {
  return JSON.stringify([normalized(question.question),
    normalized(("clinicalCase" in question && question.clinicalCase) || ""), question.options.map(normalized).sort()]);
}

export function duplicateQuestionSlots(maps: MapRecord[]): DuplicateSlot[] {
  const seen = new Set<string>();
  return [...maps].sort((a, b) => a.chunkIndex - b.chunkIndex).flatMap((map) =>
    (map.questions || []).flatMap((question, index) => {
      const key = questionTask(question);
      if (seen.has(key)) return [{ chunkIndex: map.chunkIndex, index }];
      seen.add(key);
      return [];
    }));
}

type ClinicalQuestionText = Pick<QuizQuestionV2, "question" | "options" | "correctOptionIds" | "explanation" | "optionExplanations">
  & Partial<Pick<QuizQuestionV2, "clinicalCase" | "knowledgeTarget" | "assessmentObjective">>;

// This is a conservative unsupported-detail guard, not a clinical truth checker.
// Incorrect dose comparisons may be useful distractors when their explanation
// supplies a source-supported quantity in the same unit.
export function validateAuthoredClinicalDetails(source: string, item: ClinicalQuestionText): void {
  if (classifyStudyDomain(source) === "general") return;
  const normalize = (text: string) => normalized(text.normalize("NFC"));
  const sourceTerms = normalize(source);
  const quantities = (text: string) => [...normalize(text).matchAll(/(?<![\p{L}\p{N}])\d+(?:[.,]\d+)?\s*[- ]?\s*(mg|mcg|µg|g|days?|weeks?|months?|hours?|ngày|tuần|tháng|giờ)(?![\p{L}\p{N}])/gu)]
    .map((match) => ({ value: match[0].replace(/[\s-]/gu, "").replace(",", "."), unit: match[1] }));
  const supported = quantities(source);
  const hasQuantity = (value: string) => supported.some((q) => q.value === value);
  const supportedUnitIn = (text: string, unit: string) => quantities(text).some((q) => q.unit === unit && hasQuantity(q.value));
  const falseComparisons = new Set(item.options.flatMap((option, index) => item.correctOptionIds.includes(index) ? [] :
    quantities(option).filter((q) => supportedUnitIn(item.optionExplanations[index], q.unit)).map((q) => q.value)));
  const check = (text: string, allowContrast = false) => {
    const drugs = normalize(text).match(/\b(?:amoxicillin|penicillin|clindamycin|azithromycin|doxycycline|ibuprofen|naproxen|acetaminophen|paracetamol|metformin|insulin|warfarin|apixaban)\b/g) || [];
    if (drugs.some((drug) => !sourceTerms.includes(drug)) || quantities(text).some((q) => !hasQuantity(q.value) &&
        !(allowContrast && falseComparisons.has(q.value) && supportedUnitIn(text, q.unit)))) {
      throw new AssessmentValidationError("Assessment item invented a clinical drug, dose or duration absent from the PDF source.");
    }
  };
  for (const text of [item.question, item.clinicalCase, item.knowledgeTarget, item.assessmentObjective]) if (text) check(text);
  check(item.explanation, true);
  item.optionExplanations.forEach((text) => check(text, true));
  item.options.forEach((text, index) => {
    // Include the explanation only for the deliberately false comparison. Correct
    // options, cases and stems still require their exact quantity in the source.
    check(item.correctOptionIds.includes(index) ? text : `${text} ${item.optionExplanations[index]}`, !item.correctOptionIds.includes(index));
  });
}

export function validateQuestionSize(question: QuizQuestionV2, index?: number): void {
  if (new TextEncoder().encode(JSON.stringify(question)).byteLength > MAX_QUESTION_BYTES) {
    throw new AssessmentValidationError(`Item ${index === undefined ? "" : `${index + 1} `}is too verbose. Shorten its explanation, case and source excerpts while preserving all necessary conditions.`);
  }
}

export function originalSourceExcerpt(source: string, excerpt: unknown): string | null {
  if (typeof excerpt !== "string" || excerpt.trim().length < 8 || excerpt.length > 20_000) return null;
  if (source.includes(excerpt)) return excerpt;
  // PDF visual line wraps are layout, not changes to the quoted words. Match only
  // whitespace differences, then retain the actual source span for provenance.
  const pattern = excerpt.trim().split(/\s+/u).map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+");
  const wrapped = source.match(new RegExp(pattern, "u"))?.[0];
  if (wrapped) return wrapped;
  // Embedded fonts can create whitespace inside Vietnamese syllables. Permit only
  // whitespace differences, retaining the actual source span; never repair letters,
  // accents, numbers, punctuation or word order to manufacture a citation.
  const compact = excerpt.replace(/\s/gu, "");
  if (compact.length < 15) return null;
  const index = source.replace(/\s/gu, "").indexOf(compact);
  if (index < 0) return null;
  let position = 0, start = -1;
  for (let cursor = 0; cursor < source.length; cursor++) {
    if (/\s/u.test(source[cursor])) continue;
    if (position === index) start = cursor;
    if (position === index + compact.length - 1) return source.slice(start, cursor + 1);
    position++;
  }
  return null;
}

export function correctOptionIds(question: QuizQuestion): number[] {
  return "correctOptionIds" in question ? question.correctOptionIds : [question.answer];
}
export function responseType(question: QuizQuestion): ResponseType {
  return "responseType" in question ? question.responseType : "single_best";
}

export function usesDirectExaminationScope(stem: string): boolean {
  return /khám trực tiếp lỗ sâu/iu.test(stem.normalize("NFC"));
}

// Preserve validation for previously saved single-answer resources.
export function validateQuestions(value: unknown, source: string, expected: number,
  startPage: number, endPage: number): LegacyQuizQuestion[] {
  if (!Array.isArray(value) || value.length !== expected) throw new Error(`Expected ${expected} complete questions.`);
  const seen = new Set<string>();
  return value.map((raw) => {
    if (!raw || typeof raw !== "object") throw new Error("Question is malformed.");
    const item = raw as Record<string, unknown>;
    if (typeof item.question !== "string" || item.question.trim().length < 15 ||
        !Array.isArray(item.options) || item.options.length !== 4 ||
        item.options.some((option) => typeof option !== "string" || option.trim().length < 2) ||
        new Set(item.options.map((option) => normalized(String(option)))).size !== 4 ||
        !Number.isInteger(item.answer) || (item.answer as number) < 0 || (item.answer as number) > 3 ||
        typeof item.explanation !== "string" || item.explanation.trim().length < 15 ||
        typeof item.source_excerpt !== "string" || item.source_excerpt.length < 8 ||
        !source.includes(item.source_excerpt)) throw new Error("Question has invalid options, answer, explanation, or source quote.");
    const key = normalized(item.question);
    if (seen.has(key)) throw new Error("Duplicate questions were generated.");
    seen.add(key);
    return { question: item.question.trim(), options: item.options.map((option) => String(option).trim()) as LegacyQuizQuestion["options"],
      answer: item.answer as number, explanation: item.explanation.trim(), sourceExcerpt: item.source_excerpt,
      startPage, endPage };
  });
}

export function validateQuestionsV2(value: unknown, source: string, formats: ResponseType[], families: string[],
  startPage: number, endPage: number): QuizQuestionV2[] {
  if (!Array.isArray(value) || value.length !== formats.length || formats.length !== families.length) {
    throw new AssessmentValidationError(`Expected ${formats.length} complete assessment items.`);
  }
  const seen = new Set<string>();
  return value.map((raw, index) => {
    if (!raw || typeof raw !== "object") throw new AssessmentValidationError("Assessment item is malformed.");
    const item = raw as Record<string, unknown>;
    const options = item.options;
    const keys = item.correct_option_ids;
    const explanations = item.option_explanations;
    if (!Array.isArray(keys)) throw new AssessmentValidationError(`Item ${index + 1} omitted correct_option_ids.`);
    if (!Array.isArray(explanations)) throw new AssessmentValidationError(`Item ${index + 1} omitted option_explanations.`);
    if (formats[index] === "single_best" && item.selection_count != null) {
      throw new AssessmentValidationError(`Item ${index + 1} must set selection_count to null for single_best.`);
    }
    if (formats[index] === "select_n" && item.selection_count !== keys.length) {
      throw new AssessmentValidationError(`Item ${index + 1} selection_count must equal correct_option_ids length.`);
    }
    const sourceExcerpt = originalSourceExcerpt(source, item.source_excerpt);
    if (!sourceExcerpt) {
      throw new AssessmentValidationError(`Item ${index + 1} must copy an exact contiguous source_excerpt.`);
    }
    if (item.response_type !== formats[index] || item.question_family !== families[index] ||
        !QUESTION_FAMILIES.includes(item.question_family as typeof QUESTION_FAMILIES[number]) ||
        !["remember", "understand", "apply", "analyze"].includes(String(item.cognitive_demand)) ||
        !["foundational", "intermediate", "advanced"].includes(String(item.difficulty)) ||
        typeof item.question !== "string" || item.question.trim().length < 18 ||
        !Array.isArray(options) || options.length < 4 || options.length > 6 ||
        options.some((option) => typeof option !== "string" || option.trim().length < 2) ||
        new Set(options.map((option) => normalized(String(option)))).size !== options.length ||
        !Array.isArray(keys) || keys.length < 1 || keys.length >= options.length ||
        keys.some((key) => !Number.isInteger(key) || key < 0 || key >= options.length) || new Set(keys).size !== keys.length ||
        (formats[index] === "single_best" && keys.length !== 1) ||
        (formats[index] !== "single_best" && keys.length < 2) ||
        (formats[index] === "select_n" && item.selection_count !== keys.length) ||
        (formats[index] !== "select_n" && item.selection_count != null) ||
        typeof item.explanation !== "string" || item.explanation.trim().length < 35 ||
        !Array.isArray(explanations) || explanations.length !== options.length ||
        explanations.some((part) => typeof part !== "string" || part.trim().length < 12) ||
        !sourceExcerpt) {
      throw new AssessmentValidationError("Assessment item has invalid evidence, answers, explanations or response format.");
    }
    const stem = normalized(item.question);
    if (options.some((option) => /(?<![\p{L}\p{N}])[A-F]\s*(?:và|and|hoặc|or|&)\s*[A-F](?![\p{L}\p{N}])/iu.test(option) ||
        /(?:tất cả|không có).*(?:đáp án|lựa chọn).*(?:trên|đúng)|(?:all|none) of the above/i.test(option))) {
      throw new AssessmentValidationError("Write independent options without letter-linked or all/none-of-the-above shortcuts; display order is randomized.");
    }
    if (/(?:câu|tình huống|ca bệnh) (?:hỏi )?(?:trước|ở trên)|previous question/i.test(item.question)) {
      throw new AssessmentValidationError("Make the item self-contained; do not depend on a previous item or its display order.");
    }
    if (seen.has(stem)) throw new AssessmentValidationError("Duplicate assessment items were generated.");
    seen.add(stem);
    const question: QuizQuestionV2 = { id: `${startPage}-${endPage}-${index + 1}`, responseType: formats[index],
      selectionCount: formats[index] === "select_n" ? keys.length : null,
      questionFamily: families[index], cognitiveDemand: item.cognitive_demand as QuizQuestionV2["cognitiveDemand"],
      difficulty: item.difficulty as QuizQuestionV2["difficulty"], question: item.question.trim(),
      options: options.map((part) => String(part).trim()), correctOptionIds: [...keys].sort((a, b) => a - b),
      explanation: item.explanation.trim(), optionExplanations: explanations.map((part) => String(part).trim()),
      sourceExcerpt, startPage, endPage };
    validateAuthoredClinicalDetails(source, question);
    validateQuestionSize(question, index);
    return question;
  });
}

export function selectCoveredQuestions(maps: MapRecord[], count: number): QuizQuestion[] {
  if (maps.some((map) => map.schema === 3)) {
    const questions = maps.flatMap((map) => map.questions || []);
    if (questions.length !== count) throw new AssessmentCountError("Assessment blueprint could not be completed. Retry the quiz.");
    // Compare complete tasks, not generic stems; retain the earliest occurrence.
    const duplicates = duplicateQuestionSlots(maps);
    if (duplicates.length) throw new DuplicateAssessmentError(duplicates);
    return questions.sort((a, b) => a.startPage - b.startPage);
  }
  const byChunk = maps.map((map) => map.questions || []);
  const seen = new Set<string>();
  const chosen: QuizQuestion[] = [];
  const usedChunk = new Set<number>();
  for (let slot = 0; slot < count; slot++) {
    const target = Math.min(maps.length - 1, Math.floor((slot + 0.5) * maps.length / count));
    let selected: { chunk: number; question: QuizQuestion } | null = null;
    for (const preferNew of [true, false]) {
      for (let distance = 0; distance < maps.length && !selected; distance++) {
        for (const chunk of [target - distance, target + distance]) {
          if (chunk < 0 || chunk >= maps.length || (preferNew && usedChunk.has(chunk))) continue;
          const candidate = byChunk[chunk].find((question) => !seen.has(normalized(question.question)));
          if (candidate) { selected = { chunk, question: candidate }; break; }
        }
      }
      if (selected) break;
    }
    if (!selected) throw new Error("Not enough distinct, source-backed questions. Try a smaller quiz.");
    chosen.push(selected.question); seen.add(normalized(selected.question.question)); usedChunk.add(selected.chunk);
  }
  return chosen.sort((a, b) => a.startPage - b.startPage);
}

// Model-centric generation keeps useful siblings when a group has fewer items
// than its planning target. Exact duplicates are removed without another model
// request; provenance and scoring still belong to the original signed maps.
export function selectUsefulQuestions(maps: MapRecord[]): QuizQuestion[] {
  const seen = new Set<string>();
  return [...maps].sort((a, b) => a.chunkIndex - b.chunkIndex).flatMap((map) =>
    (map.questions || []).filter((question) => {
      const key = questionTask(question);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })).sort((a, b) => a.startPage - b.startPage);
}

function publicationSource(question: QuizQuestion) {
  const primary = "sourceLocations" in question ? question.sourceLocations?.filter((item) => item.role !== "related") : undefined;
  const anchors = primary?.length ? [...new Set(primary.map((item) => item.spanId || normalized(item.excerpt)))].sort()
    : [normalized(question.sourceExcerpt)];
  return [question.startPage, question.endPage, anchors];
}

function groupQuizQuestions<T extends QuizQuestion>(questions: T[], identify: (question: T) => string) {
  const groups = new Map<string, { question: T; answer: string; conflict: boolean }>();
  for (const question of questions) {
    const key = identify(question);
    const answer = JSON.stringify(correctOptionIds(question).map((index) => normalized(question.options[index])).sort());
    const existing = groups.get(key);
    if (!existing) groups.set(key, { question, answer, conflict: false });
    else if (existing.answer !== answer) existing.conflict = true;
  }
  const selected = [...groups.values()];
  return { questions: selected.filter((item) => !item.conflict).map((item) => item.question),
    conflictingStems: selected.filter((item) => item.conflict).length };
}

export function selectQuizDrafts(questions: QuizQuestionV2[]) {
  return groupQuizQuestions(questions, (question) => JSON.stringify([questionTask(question), ...publicationSource(question)]));
}

function quizDecision(question: QuizQuestionV2) {
  const stem = normalized(question.question.normalize("NFC"));
  // Keep causal and conditional lead-ins in the task.
  const secondary = stem.split(/\.\s+(?:ngoài ra|mặt khác),\s+/u).at(-1);
  return JSON.stringify([secondary, normalized(question.clinicalCase || ""),
    question.correctOptionIds.map((index) => normalized(question.options[index].normalize("NFC")).replace(/[.!?]+$/u, "")).sort()]);
}

function decisionAnchors(question: QuizQuestionV2) {
  return (question.sourceLocations || []).flatMap(({ role, spanId }) => role !== "related" && spanId ? [spanId] : []);
}

export function completesQuizTaskCoverage(prior: QuizQuestion, successor: QuizQuestionV2) {
  return "correctOptionIds" in prior && !prior.objectiveId && !!successor.objectiveId &&
    (successor.verificationStatus === "verified" || successor.verificationStatus === "repaired") &&
    quizDecision(prior) === quizDecision(successor) &&
    decisionAnchors(prior).some((id) => decisionAnchors(successor).includes(id));
}

export function excludeRepeatedQuizTasks(questions: QuizQuestionV2[], accepted: QuizQuestion[], allowCoverageUpgrade = false) {
  const entries = new Map<string, QuizQuestionV2[]>();
  const record = (question: QuizQuestionV2) => {
    const key = quizDecision(question);
    const prior = entries.get(key);
    if (prior) prior.push(question);
    else entries.set(key, [question]);
  };
  for (const prior of accepted) if ("correctOptionIds" in prior) record(prior);
  const saved = new Set(accepted);
  return questions.filter((question) => {
    const anchors = decisionAnchors(question);
    const duplicates = entries.get(quizDecision(question)) || [];
    if (duplicates.some((prior) => decisionAnchors(prior).some((id) => anchors.includes(id)) &&
      !(allowCoverageUpgrade && saved.has(prior) && completesQuizTaskCoverage(prior, question)))) return false;
    record(question);
    return true;
  });
}

export function selectQuizPublication(maps: MapRecord[]) {
  const ordered = [...maps].sort((a, b) => a.chunkIndex - b.chunkIndex).flatMap((map) => map.questions || []);
  const result = groupQuizQuestions(ordered, (question) => {
    const clinicalCase = "clinicalCase" in question ? question.clinicalCase || "" : "";
    return JSON.stringify([normalized(question.question), normalized(clinicalCase), responseType(question), ...publicationSource(question)]);
  });
  return { ...result, questions: result.questions.sort((a, b) => a.startPage - b.startPage) };
}

export function normalizedAnswers(questions: QuizQuestion[], answers: unknown): number[][] {
  if (!Array.isArray(answers) || answers.length !== questions.length) throw new Error("Answer every question before submitting.");
  return questions.map((question, index) => {
    const raw = answers[index];
    const selected = typeof raw === "number" ? [raw] : raw;
    if (!Array.isArray(selected) || selected.length < 1 || selected.some((id) =>
      !Number.isInteger(id) || id < 0 || id >= question.options.length) || new Set(selected).size !== selected.length ||
      (responseType(question) === "single_best" && selected.length !== 1) ||
      (responseType(question) === "select_n" && selected.length !== (question as QuizQuestionV2).selectionCount)) {
      throw new Error("Answer every question using the required number of choices.");
    }
    return [...selected].sort((a, b) => a - b);
  });
}

export function scoreQuiz(questions: QuizQuestion[], answers: unknown): number {
  const selected = normalizedAnswers(questions, answers);
  return questions.reduce((total, question, index) => total + Number(JSON.stringify([...correctOptionIds(question)].sort((a, b) => a - b)) ===
    JSON.stringify(selected[index])), 0);
}

import { readFileSync } from "node:fs";
import { academicSlots } from "./academic-slots.mjs";

const path = process.argv[2];
if (!path) throw new Error("Pass a private integrated-trial receipt path.");
const trial = JSON.parse(readFileSync(path, "utf8"));
const saved = (trial.artifact ?? trial).payload?.questions;
if (!Array.isArray(saved) && !Array.isArray(trial.results)) throw Error("Expected a quiz or an integrated receipt.");
const results = trial.results || [];
trial.semantics ??= [];
const questions = saved ?? results.flatMap((part) => part.questions || []);
// Independent structural audit. Findings require inspection of original groupings,
// especially where a conjunction forms part of an individual label.
const numbers = ["", "một", "hai", "ba", "bốn", "năm", "sáu", "bảy", "tám", "chín", "mười"];
const enumerationReview = [];
const structureReview = [];
const ids = new Set();
for (const [index, item] of questions.entries()) {
  const { id, options, correctOptionIds: key, optionExplanations: reasons } = item;
  if (!Array.isArray(options) || !Array.isArray(key) || !Array.isArray(reasons))
    throw Error("Expected V2 question arrays at index " + index);
  const labels = options.map(s => s.normalize("NFC").trim().toLowerCase());
  if (!id || ids.has(id) || !key.length || key.length >= options.length || new Set(key).size !== key.length ||
      key.some(i => !Number.isInteger(i) || i < 0 || i >= options.length) ||
      item.responseType === "single_best" && key.length !== 1 ||
      item.responseType === "select_n" && key.length !== item.selectionCount ||
      new Set(labels).size !== options.length || options.length !== reasons.length ||
      !Number.isInteger(item.startPage) || !Number.isInteger(item.endPage) || item.startPage < 1 ||
      item.endPage < item.startPage || item.endPage > (trial.artifact ?? trial).pageCount ||
      [item.question, item.explanation, item.sourceExcerpt, ...labels, ...reasons].some(s => !s?.trim()))
    structureReview.push({ index, id });
  ids.add(id);
  for (const [field, value] of Object.entries({ case: item.clinicalCase, stem: item.question,
    explanation: item.explanation, ...Object.fromEntries(options.flatMap((s, i) =>
      [["option-" + i, s], ["reason-" + i, reasons[i]]])) })) {
    const pattern = /(?:liệt kê|gồm|chia thành|có)\s+(\d+|hai|ba|bốn|năm|sáu|bảy|tám|chín|mười)\s+(?:nhóm|loại|thể|bước|dạng)[^:.!?\n]{0,70}:\s*([^\n.!?]+)/gu;
    for (const match of (value || "").normalize("NFC").toLowerCase().matchAll(pattern)) {
      if (/ví dụ|chẳng hạn|như |…|\d,\d|[()]/u.test(match[0]) || !match[2].includes(",")) continue;
      const expected = Number(match[1]) || numbers.indexOf(match[1]);
      const named = match[2].split(/,\s*(?:và\s+)?|\s+và\s+/u).filter(s => s.trim()).length;
      if (expected !== named) enumerationReview.push({ index, id, field, expected, named });
    }
  }
}
const bySection = Object.groupBy(results, (part) => part.sectionId);
const providers = trial.providers || [];
const visibleCorruption = (value) => /[�\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/u.test(value) ||
  /[\p{L}]*[\u00c0-\u1eff][A-Za-z]{5,}[\p{L}]*/u.test(value) ||
  /[\p{L}][_{][\p{L}]|NC cầu răng|cấn sâu|(?<!\p{L})tram(?!\p{L})|phát triện|kích thạch|địịnh|hydroksi|aggreate/iu.test(value);
const wrongOptions = questions.flatMap((item) => item.options.filter((_, index) =>
  !item.correctOptionIds.includes(index)));
const durations = providers.filter((item) => item.upstreamStatus === 200)
  .map((item) => item.elapsedMs).sort((a, b) => a - b);
const successfulDurations = providers.filter((item) => item.outcome === "completed")
  .map((item) => item.elapsedMs).sort((a, b) => a - b);
const semanticPages = new Set(trial.semantics.flatMap((item) => item.understanding.targets.map((target) => target.page)));
const citedPages = new Set(questions.flatMap((item) => item.sourceLocations?.flatMap((location) =>
  Number.isInteger(location.startPage) && Number.isInteger(location.endPage) &&
  location.endPage >= location.startPage && location.endPage - location.startPage < 100
    ? Array.from({ length: location.endPage - location.startPage + 1 }, (_, index) => location.startPage + index) : []) || []));
const q = (values, fraction) => values.length ? Math.round(values[Math.min(values.length - 1,
  Math.floor((values.length - 1) * fraction))] / 100) / 10 : null;
const summary = {
  input: saved ? "saved bank" : "historical parts",
  distinctIds: ids.size, structureReview, enumerationReview,
  categorizedClinical: questions.filter(item => item.assessmentCategory === "clinical").length,
  categorizedTheory: questions.filter(item => item.assessmentCategory === "theory").length,
  trial: trial.trial, elapsedMinutes: Math.round(trial.elapsedMs / 6000) / 10,
  semanticGroups: `${trial.semantics.length}/${trial.groups}`,
  preparedTargets: trial.semantics.reduce((sum, item) => sum + item.understanding.targets.length, 0),
  pagesWithSemanticTargets: semanticPages.size,
  citedQuestionPages: citedPages.size,
  // Page overlap is not proof that a semantic target was assessed.
  pagesWithBothTargetAndQuestion: [...semanticPages].filter((page) => citedPages.has(page)).length,
  semanticLimitations: trial.semantics.reduce((sum, item) => sum + item.understanding.limitations.length, 0),
  semanticCorruptTargets: trial.semantics.flatMap((group) => group.understanding.targets
    .filter((target) => visibleCorruption(`${target.concept} ${target.assess}`))
    .map((target) => ({ group: group.group + 1, page: target.page }))),
  semanticTaskMinutes: Math.round(trial.semantics.reduce((sum, item) => sum + item.elapsedMs, 0) / 6000) / 10,
  questionTaskMinutes: Math.round(results.reduce((sum, item) => sum + item.elapsedMs, 0) / 6000) / 10,
  researchTaskSeconds: Math.round(results.reduce((sum, item) => sum + (item.researchElapsedMs || 0), 0) / 100) / 10,
  semanticPromptCharactersMean: trial.semantics.some((item) => item.promptCharacters)
    ? Math.round(trial.semantics.reduce((sum, item) => sum + (item.promptCharacters || 0), 0) / trial.semantics.length) : null,
  semanticPromptCharactersTotal: trial.semantics.reduce((sum, item) => sum + (item.promptCharacters || 0), 0),
  sourceParts: `${results.length}/${trial.parts}`,
  failedParts: results.filter((part) => part.error || !part.questions?.length)
    .map((part) => ({ part: part.index + 1, pages: part.pages, error: part.error || "no questions" })),
  questionCount: questions.length,
  questionPromptCharactersMean: results.some((item) => item.promptCharacters)
    ? Math.round(results.reduce((sum, item) => sum + (item.promptCharacters || 0), 0) / results.length) : null,
  questionPromptCharactersTotal: results.reduce((sum, item) => sum + (item.promptCharacters || 0), 0),
  singleBest: questions.filter((item) => item.responseType === "single_best").length,
  multipleAnswer: questions.filter((item) => item.responseType !== "single_best").length,
  nearlyAllCorrect: questions.filter((item) => item.correctOptionIds.length >= item.options.length - 1).length,
  absoluteCueWrongOptions: wrongOptions.filter((option) => /(?<!\p{L})(?:chỉ|luôn|mọi|hoàn toàn|tất cả|không bao giờ)(?!\p{L})/iu.test(option)).length,
  wrongOptions: wrongOptions.length,
  clinicalSituations: questions.filter((item) => item.clinicalCase).length,
  externallyGroundedCases: questions.filter((item) => item.grounding === "clinical_research").length,
  caseSourcesOfferedToParts: results.filter((part) => part.researchCases > 0).length,
  provider: providers.length ? {
    attempts: providers.length,
    completed: providers.filter((item) => item.outcome === "completed").length,
    throttles: providers.filter((item) => item.upstreamStatus === 429).length,
    overHosted260Seconds: providers.filter((item) => item.elapsedMs > 260_000).length,
    medianSuccessSeconds: durations.length ? Math.round(durations[Math.floor(durations.length / 2)] / 100) / 10 : null,
    meanCompletedSeconds: successfulDurations.length ? Math.round(successfulDurations.reduce((sum, value) => sum + value, 0) / successfulDurations.length / 100) / 10 : null,
    p95SuccessSeconds: q(durations, 0.95),
    maxSeconds: Math.round(Math.max(...providers.map((item) => item.elapsedMs)) / 100) / 10,
    modelSlotMinutes: Math.round(providers.reduce((sum, item) => sum + item.elapsedMs, 0) / 6000) / 10,
    averageObservedSlotOccupancy: trial.elapsedMs ? Math.round(providers.reduce((sum, item) => sum + item.elapsedMs, 0) / trial.elapsedMs * 100) / 100 : null,
    peakObservedInFlight: Math.max(...providers.map((item) => item.observedInFlight || 0)),
    tokens: {
      input: providers.reduce((sum, item) => sum + (item.usage?.input || 0), 0),
      output: providers.reduce((sum, item) => sum + (item.usage?.output || 0), 0),
      total: providers.reduce((sum, item) => sum + (item.usage?.total || 0), 0),
      missingUsage: providers.filter((item) => !item.usage?.total).length,
    },
  } : "not captured in this receipt",
  researchRequests: trial.research?.length ?? "not captured in this receipt",
  methodLinked: questions.filter((item) => item.assessmentMethodSources?.length).length,
  visiblyCorrupt: questions.filter((item) => visibleCorruption([
    item.clinicalCase, item.question, item.explanation, ...item.options, ...item.optionExplanations].join(" ")))
    .map((item) => item.id),
  possibleSingularStemWithMultipleKey: questions.filter((item) => item.correctOptionIds.length > 1 &&
    /(?:đáp án|lựa chọn|phương án) (?:nào )?(?:đúng|phù hợp|tốt) nhất|chọn một|(?:cái|điều) nào/iu.test(item.question))
    .map((item) => item.id),
  sections: Object.entries(bySection).map(([id, parts]) => ({ id,
    parts: parts.length, questions: parts.reduce((sum, part) => sum + part.questions.length, 0),
    sourcePagesWithQuestions: new Set(parts.flatMap((part) => part.questions.map((item) => item.pageNumber ?? item.sourcePage ?? item.startPage).filter(Number.isInteger))).size,
  })),
};
// An artifact cannot establish telemetry or the number of attempted tasks.
if (saved && !trial.results) {
  for (const name of Object.keys(summary))
    if (/^(trial|elapsed|semantic|prepared|pagesWith|sourceParts|failedParts|questionPrompt|questionTask|researchTask|caseSources|sections)/u.test(name))
      delete summary[name];
}
if (process.argv[3]) {
  const json = file => JSON.parse(readFileSync(file, "utf8"));
  if (!saved || !process.argv[4]) throw Error("Pass the saved bank, budget, signed maps and optional events journal.");
  const events = process.argv[5] ? readFileSync(process.argv[5], "utf8").trim().split(/\r?\n/u).map(JSON.parse) : [];
  summary.academic = academicSlots(json(process.argv[3]), json(process.argv[4]), trial.artifact ?? trial, events);
}
console.log(JSON.stringify(summary, null, 2));

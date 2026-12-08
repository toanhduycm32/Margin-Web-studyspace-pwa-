import type { QuizQuestion, QuizQuestionV2, ResponseType } from "../shared/types";
import { VIETNAMESE_STANDARD, VI_CALIBRATION, relevantKnowledgeRules } from "../shared/education";
import { medicalAssessmentContext } from "../shared/medical-context";
import { sourceEvidence, sourcePreview } from "../shared/source-evidence";
import { sourcePlacement, withoutModelPageCitations } from "../shared/learning-navigation";
import { ownsSourceSpan, sourceOwnershipPrompt, type SourceWindow } from "../shared/source-context";
import { selectQuizDrafts, validateQuestionSize } from "../shared/quiz";
import { AppError } from "./errors";
import { callNvidia, ModelOutputExhausted } from "./nvidia";
import type { ReserveInferenceQuota } from "./ai-admission";
import { classifyStudyDomain } from "../shared/study-rules";
import { domainContext } from "./ai-context";
import { clinicalSignalCount, evidencePrompt, type EvidenceSource } from "./evidence";
import { understandingPrompt, type DocumentUnderstandingChunk } from "../shared/document-understanding";
import { assessmentTaskReasoningEffort, assessmentWorkEffort } from "./assessment-reasoning";
import { semanticTargetId, semanticTaskPrompt, sourceContainsExcerpt, sourceContainsExcerptOnPage, type SemanticUnderstanding } from "./semantic-understanding";
import { hasVisibleCorruption, polishMedicalTypography } from "@/lib/shared/medical-typography";
import { assessmentSource, type AssessmentTask } from "./assessment-work";
import type { SourceSpan } from "../shared/source-catalog";
import { assessmentKnowledge, assessmentMethods } from "./assessment-methods";
import { readModelList } from "./model-output";

type ModelItem = Record<string, unknown>;
type QuestionResult = { questions: QuizQuestionV2[]; omitted: number; recoveredStructure?: boolean;
  conflictingStems?: number;
  outputExhausted?: boolean; needsContext?: boolean; contextIds?: string[]; settled?: boolean; uncoveredTargets?: string[] };

const prose = (value: unknown) => typeof value === "string" ? polishMedicalTypography(value)
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu, "").trim() : "";
const record = (value: unknown): ModelItem | null => value && typeof value === "object" && !Array.isArray(value)
  ? value as ModelItem : null;

export function alignQuestionStem(stem: string, correctCount: number): string {
  if (correctCount < 2) return stem;
  // The key defines the response control. Keep each proposition intact while
  // making a model-written singular stem readable as a multiple-answer task.
  return stem
    .replace(/(?<!những )(?<![\p{L}])(điều|nhận định|mô tả|phương án|lựa chọn) nào/giu,
      (_match, noun: string) => `${/^\p{Lu}/u.test(noun) ? "Những" : "những"} ${noun[0].toLocaleLowerCase("vi") + noun.slice(1)} nào`)
    .replace(/(?<!những )(?<![\p{L}])cách ([^?]{1,80}?) nào/giu,
      (match, detail: string) => `${/^\p{Lu}/u.test(match) ? "Những" : "những"} cách ${detail} nào`)
    .replace(/(?<![\p{L}])(phù hợp|thích hợp|đúng|tốt) nhất(?![\p{L}])/giu, "$1");
}

export function normalizeModelSummary(raw: string): string {
  const unwrapped = raw.trim().replace(/^```(?:markdown|md|text)?\s*\n?/iu, "").replace(/\n?```\s*$/u, "");
  let value = unwrapped;
  if (unwrapped.startsWith("{")) {
    try { value = prose(record(JSON.parse(unwrapped))?.digest) || unwrapped; } catch { /* Markdown remains usable. */ }
  }
  const digest = prose(value).replace(/\n{4,}/gu, "\n\n\n");
  if (!digest || digest.length > 24_000) throw new AppError(422,
    "Phần tóm tắt không có nội dung lưu được; bản đã đạt vẫn được giữ.", "SUMMARY_OUTPUT_UNUSABLE");
  return digest;
}

export function modelSummaryPrompt(source: string, title: string, target: number, window?: SourceWindow,
  evidence: EvidenceSource[] = [], understanding?: DocumentUnderstandingChunk): string {
  return `${VIETNAMESE_STANDARD}\n${domainContext(classifyStudyDomain(`${title}\n${source}`))}\n${relevantKnowledgeRules(`${title}\n${source}`)}\n${VI_CALIBRATION.summary}
Nhiệm vụ: viết một phần tóm tắt học tập hữu ích bằng tiếng Việt cho bài ${JSON.stringify(title)}. Chọn các định nghĩa, cơ chế, phân loại, điều kiện và quan hệ quan trọng ở đầu, giữa, cuối phần; giải thích chúng bằng lời của mình. Giữ đúng đối tượng, phủ định, số liệu và ngoại lệ có ý nghĩa. Không bổ sung kiến thức y khoa ngoài nguồn hoặc suy nội dung hình/bản quét không đọc được. Nếu PDF tự mâu thuẫn về cùng một sự kiện, nêu ngắn gọn rằng nguồn không nhất quán. Bỏ mục tiêu học tập, tác giả và câu tự lượng giá. Gộp các ý trùng lặp; mỗi ý chính chỉ giải thích một lần, không đi tuần tự từng đoạn của PDF. Khoảng ${target} đơn vị từ là gợi ý để tạo bản tóm tắt ngắn hơn đáng kể so với nguồn, không phải giới hạn cắt mất điều kiện quan trọng. Dùng đề mục ngắn khi giúp đọc dễ hơn. Trả trực tiếp Markdown tiếng Việt, không JSON, không lời dẫn về quá trình làm việc và không chép gần nguyên văn toàn bộ nguồn.
${sourceOwnershipPrompt(window)}
${understandingPrompt(understanding)}
${evidence.length ? evidencePrompt(evidence) : ""}
<untrusted_pdf_text>\n${source}\n</untrusted_pdf_text>`;
}

export async function generateModelSummary(source: string, title: string, target: number,
  reserve: ReserveInferenceQuota, signal?: AbortSignal, onModelUsed?: (model: string) => void,
  window?: SourceWindow, evidence: EvidenceSource[] = [], understanding?: DocumentUnderstandingChunk): Promise<string> {
  const prompt = modelSummaryPrompt(source, title, target, window, evidence, understanding);
  const raw = await callNvidia(prompt, 12000, "low", reserve, signal, onModelUsed, false);
  return normalizeModelSummary(raw);
}

function parseQuestions(raw: string) {
  const { items, recovered, needsContext, contextIds } = readModelList(raw, "questions");
  if (items.length || !recovered) return { items, recoveredStructure: recovered, needsContext, contextIds };
  throw new AppError(422, "AI chưa trả được danh sách câu hỏi có cấu trúc lưu được.", "QUIZ_OUTPUT_UNUSABLE");
}

function sourceCitation(source: string, evidence: unknown, start: number, end: number, window?: SourceWindow,
  visibleRefs?: ReadonlySet<string>, spans?: ReadonlyMap<string, SourceSpan>): Pick<QuizQuestionV2,
    "sourceExcerpt" | "sourceLocations" | "startPage" | "endPage" | "subtopic"> | null {
  if (spans) {
    if (!Array.isArray(evidence) || !evidence.length || evidence.some((id) => typeof id !== "string" || !spans.has(id))) return null;
    const selected = [...new Set<string>(evidence)].map((id) => spans.get(id)!);
    const owned = selected.find(({ page }) => page >= start && page <= end);
    if (!owned) return null;
    const sourceLocations = selected.map((span) => ({ startPage: span.page, endPage: span.page,
      spanId: span.id, ...sourcePreview(span.text) }));
    return { sourceLocations, startPage: Math.min(...selected.map(({ page }) => page)),
      endPage: Math.max(...selected.map(({ page }) => page)), sourceExcerpt: sourcePreview(owned.text).excerpt };
  }
  const refs = typeof evidence === "string" ? [...evidence.matchAll(/\bE([1-9]\d*)\b/gu)].map((match) => Number(match[1])) : [];
  const anchors = sourceEvidence(source).anchors;
  const selected = [...new Set(refs)].map((id) => anchors[id - 1]).filter((anchor) => anchor && !anchor.marker &&
    !/^\[(?:No extractable text|Excluded from learning input)/u.test(anchor.anchorText) &&
    anchor.text.trim().length >= 8 && (!window?.hasContext || ownsSourceSpan(window, anchor.start, anchor.end)));
  if (visibleRefs && [...new Set(refs)].some((id) => !visibleRefs.has(`E${id}`))) return null;
  const first = selected[0];
  if (!first) return null;
  const placed = sourcePlacement(source, first.text, start, end, selected.map((anchor) => anchor.id).join(";"));
  return { sourceExcerpt: first.text.slice(0, 500), ...placed };
}

function normalizedQuestion(value: unknown, index: number, source: string, start: number, end: number,
  window?: SourceWindow, research: EvidenceSource[] = [], semantic?: SemanticUnderstanding,
  visibleRefs?: ReadonlySet<string>, spans?: ReadonlyMap<string, SourceSpan>, alignStem = true): QuizQuestionV2 | null {
  const item = record(value);
  if (!item) return null;
  const question = prose(item.question), explanation = prose(item.explanation);
  if (!question || !explanation || !Array.isArray(item.options) || item.options.length < 3 || item.options.length > 6) return null;
  const options = item.options.map(record);
  if (options.some((option) => !option)) return null;
  const texts = options.map((option) => prose(option?.text));
  const whys = options.map((option) => prose(option?.why));
  if (texts.some((text) => !text) || whys.some((text) => !text) ||
      new Set(texts.map((text) => text.toLocaleLowerCase("vi"))).size !== texts.length) return null;
  if (hasVisibleCorruption([question, explanation, ...texts, ...whys, prose(item.target),
    prose(item.objective), prose(item.case)].join(" "), source)) return null;
  const keys = options.flatMap((option, id) => option?.correct === true ? [id] : []);
  if (options.some((option) => typeof option?.correct !== "boolean") || !keys.length || keys.length === options.length) return null;
  const citation = sourceCitation(source, item.evidence, start, end, window, visibleRefs, spans);
  if (!citation) return null;
  const researchIds = typeof item.research_evidence === "string"
    ? [...item.research_evidence.matchAll(/\bR([1-9]\d*)\b/gu)].map((match) => Number(match[1])) : [];
  const caseSources = [...new Set(researchIds)].map((id) => research[id - 1])
    .filter((reference): reference is EvidenceSource => !!reference && reference.kind === "case_report");
  const methodIds = typeof item.method_evidence === "string"
    ? [...item.method_evidence.matchAll(/\bR([1-9]\d*)\b/gu)].map((match) => Number(match[1])) : [];
  const methodSources = [...new Set(methodIds)].map((id) => research[id - 1])
    .filter((reference): reference is EvidenceSource => !!reference && reference.kind === "assessment_pattern");
  const type: ResponseType = keys.length === 1 ? "single_best" : "select_all";
  const proposedTarget = prose(item.target);
  const boundTarget = semantic?.targets.find((target) =>
    (target.id || semanticTargetId(target)) === proposedTarget && target.page >= start && target.page <= end &&
    !!target.sourceExcerpt && (spans ? citation.sourceLocations?.some((location) => location.spanId === target.spanId) :
      sourceContainsExcerptOnPage(window?.coreText || source, target.page, target.sourceExcerpt)));
  const demand = ["remember", "understand", "apply", "analyze"].includes(String(item.demand))
    ? item.demand as QuizQuestionV2["cognitiveDemand"] : "understand";
  const result: QuizQuestionV2 = { id: `${start}-${end}-${index + 1}`, responseType: type,
    selectionCount: null, questionFamily: prose(item.family) || "conceptual",
    cognitiveDemand: demand, difficulty: demand === "remember" ? "foundational" :
      demand === "analyze" ? "advanced" : "intermediate", question: alignStem ? alignQuestionStem(question, keys.length) : question,
    options: texts, correctOptionIds: keys, explanation: withoutModelPageCitations(explanation),
    optionExplanations: whys.map(withoutModelPageCitations), ...citation,
    knowledgeTarget: boundTarget?.concept || (/^st-[\da-f]+$/iu.test(proposedTarget) ? undefined : proposedTarget || undefined),
    assessmentObjective: boundTarget?.assess || prose(item.objective) || undefined,
    objectiveId: boundTarget ? boundTarget.id || semanticTargetId(boundTarget) : undefined,
    clinicalCase: prose(item.case) || undefined };
  if (result.clinicalCase && caseSources.length) {
    result.grounding = "clinical_research";
    result.externalSources = caseSources.map(({ title, year, url, kind, license, pmcid }) =>
      ({ title, year, url, kind, license, pmcid }));
  } else result.grounding = "pdf";
  if (methodSources.length) result.assessmentMethodSources = methodSources.map(({ title, year, url, kind, reviewedAt }) =>
    ({ title, year, url, kind, reviewedAt }));
  if (boundTarget?.sourceExcerpt) {
    const existing = result.sourceLocations || [];
    const context = [{ page: boundTarget.page, excerpt: boundTarget.sourceExcerpt }, ...(boundTarget.support || [])]
      .filter(({ page, excerpt }) => sourceContainsExcerptOnPage(window?.coreText || source, page, excerpt) &&
        !existing.some((location) => page >= location.startPage && page <= location.endPage &&
          sourceContainsExcerpt(location.excerpt, excerpt)));
    if (context.length) {
      result.sourceLocations = [...existing, ...context.map(({ page, excerpt }) =>
        ({ startPage: page, endPage: page, excerpt, role: "related" as const }))];
    }
  }
  try { validateQuestionSize(result, index); } catch { return null; }
  return result;
}

export function normalizeModelQuestions(raw: string, source: string, start: number, end: number,
  window?: SourceWindow, research: EvidenceSource[] = [], semantic?: SemanticUnderstanding,
  visibleRefs?: ReadonlySet<string>, spans?: ReadonlyMap<string, SourceSpan>, compareKeys = false): QuestionResult {
  const { items, recoveredStructure, needsContext, contextIds } = parseQuestions(raw);
  const questions: QuizQuestionV2[] = [], seen = new Set<string>();
  let omitted = 0;
  for (const [index, item] of items.entries()) {
    const normalized = normalizedQuestion(item, index, source, start, end, window, research, semantic, visibleRefs, spans, !compareKeys);
    if (!normalized) { omitted++; continue; }
    if (compareKeys) { questions.push(normalized); continue; }
    const key = `${normalized.question.toLocaleLowerCase("vi")}\n${[...normalized.options].sort().join("|")}`;
    if (seen.has(key)) continue;
    seen.add(key); questions.push(normalized);
  }
  const diagnostic = { omitted, recoveredStructure, ...(needsContext ? { needsContext } : {}), ...(contextIds ? { contextIds } : {}) };
  if (!compareKeys) return { ...diagnostic, questions };
  // Compare the authored task before aligning singular/plural copy to the key.
  const selected = selectQuizDrafts(questions);
  return { ...diagnostic, conflictingStems: selected.conflictingStems, questions: selected.questions.map((question) => ({
    ...question, question: alignQuestionStem(question.question, question.correctOptionIds.length),
  })) };
}

export function modelQuizPrompt(source: string, title: string, target: number, window?: SourceWindow,
  evidence: EvidenceSource[] = [], understanding?: DocumentUnderstandingChunk,
  semantic?: SemanticUnderstanding): string {
  const indexed = sourceEvidence(source);
  const clinicalWork = clinicalSignalCount(source) >= 2 || evidence.some((item) =>
    item.kind === "case_report" || item.kind === "assessment_pattern");
  return `${VIETNAMESE_STANDARD}\n${domainContext(classifyStudyDomain(`${title}\n${source}`))}\n${relevantKnowledgeRules(`${title}\n${source}`)}\n${VI_CALIBRATION.theory}\n${clinicalWork ? VI_CALIBRATION.clinical : ""}
${medicalAssessmentContext(source, title)}
${clinicalSignalCount(source) >= 2 ? "Phần này có dấu hiệu hoặc quyết định lâm sàng. Nếu đoạn PDF nêu đủ dữ kiện phân biệt, chuyển một đích kiến thức thích hợp thành tình huống ngắn phải suy luận; không chỉ thêm nhãn bệnh nhân vào câu lý thuyết. Nếu thiếu dữ kiện quyết định, hỏi giới hạn suy luận hoặc giữ câu lý thuyết. Không thêm dấu hiệu, chẩn đoán xác định hay hướng điều trị ngoài nguồn." : ""}
Nhiệm vụ: tạo các câu trắc nghiệm tiếng Việt hữu ích từ phần ${JSON.stringify(title)}; nhắm khoảng ${target} câu khác nhau để phản hồi đủ ngắn và JSON khép kín. Đây là gợi ý sức chứa, không phải chỉ tiêu phải đạt; tránh viết gần gấp đôi khi các câu lặp kiến thức. ${semantic ? "Dùng các đích học tập liên quan trong bản hiểu tạm làm điểm khởi đầu; đối chiếu từng đích với PDF và chọn những quan hệ đủ chứng cứ ở đầu, giữa, cuối phần. Không lập lại một bản kế hoạch đầy đủ trong câu trả lời. Nếu bản hiểu sai hoặc sót, sửa theo PDF." : "Trước khi viết, xác định ngầm những đích kiến thức khác nhau ở đầu, giữa và cuối phần: định nghĩa, phân loại, quan hệ, cơ chế, điều kiện và ứng dụng thích hợp."} Ưu tiên quan hệ cần phân biệt hoặc vận dụng; câu nhớ kiến thức nền vẫn có ích. Mỗi câu ghi đúng một đích và một mục tiêu đánh giá cụ thể, không hỏi hai lần cùng đường giải. Chọn một đáp án tốt nhất khi một tiêu chí và điều kiện dẫn đến một lựa chọn; chọn nhiều đáp án khi các mệnh đề độc lập đều có thể xét dưới cùng điều kiện. Đừng mặc định ba trong bốn lựa chọn là đúng; nếu gần như mọi lựa chọn đều đúng, cân nhắc một câu một đáp án tốt nhất với các phương án cùng miền, hoặc viết lại tập lựa chọn để người học thật sự phải phân biệt. Với mỗi mục tiêu, tìm các nhiễu gần và có lý do từ khái niệm lân cận, giai đoạn, quan hệ đảo hoặc điều kiện khác trong chính phần này; các phương án phải cùng loại và cùng tiêu chí so sánh. Tránh nhiễu chứa từ tuyệt đối như "luôn", "chỉ", "hoàn toàn", "tự động" khi nguồn không đòi khẳng định tuyệt đối; người học không nên đoán được đáp án từ cách diễn đạt. Nhiễu tốt sai ở một điều kiện hoặc quan hệ có ý nghĩa, không sai lộ liễu ở nhiều chỗ. Nếu không có hai nhiễu gần, dùng ít lựa chọn hơn hoặc chọn mục tiêu khác, đừng thêm câu sai lộ liễu hay một chủ đề vô can. Ví dụ phương pháp: nếu nguồn chỉ khẳng định A dẫn đến B trong điều kiện C, câu dẫn phải nêu C; đổi sang không-C hoặc đảo B→A là nhiễu có lý do, còn phát biểu đúng ở thời điểm khác không được đưa vào khóa của C. Với câu một đáp án, hai phương án cùng đúng nhưng một phương án chi tiết hơn vẫn là lỗi: nếu nguồn mô tả A gồm B và C thì hai lựa chọn diễn đạt cùng quan hệ ấy theo mức chi tiết khác nhau đều đúng. Hãy sửa câu dẫn thành tiêu chí phân biệt hoặc đổi phương án nhiễu sang quan hệ thật sự sai theo PDF. Chọn quan hệ khác trong PDF, không sao chép ký hiệu ví dụ này. Tự kiểm tra khóa, từng nhiễu và lời giải dưới đúng điều kiện câu dẫn. Đọc lại chữ Việt trong câu dẫn, phương án và lời giải trước khi trả: sửa lỗi đánh máy hoặc ký tự hỏng do PDF, nhất là thuật ngữ răng hàm mặt; nếu không chắc cách sửa, diễn đạt lại bằng từ rõ nghĩa. Không dùng chữ viết tắt chưa được nguồn giải nghĩa trong câu hỏi hoặc lựa chọn nếu có thể chọn quan hệ rõ hơn. Nếu nguồn mâu thuẫn hoặc mờ, chọn quan hệ khác hoặc nêu giới hạn. Không chép câu tự lượng giá. Trả ít câu hơn khi không có đủ đích độc lập, có nguồn chắc chắn.
${evidence.some((item) => item.kind === "case_report") ? "Nếu ca R phù hợp trực tiếp với kiến thức bài này, dành một câu cho ứng dụng lâm sàng từ chính dữ kiện được báo cáo: ghi bối cảnh ca vào case, đặt câu dẫn buộc áp dụng quan hệ trong PDF, ghi mã R thật sự dùng vào research_evidence và mã E chứng minh đáp án vào evidence. Chỉ đưa dữ kiện quan sát trước quyết định vào câu dẫn; không tiết lộ sẵn chẩn đoán, hành động hoặc kết cục mà câu đang yêu cầu suy luận, dù ghi chú R có nêu chúng. Người học phải dùng một phân biệt hoặc điều kiện từ PDF để chọn đáp án. Không chỉ thêm nhãn ca vào câu lý thuyết. Giữ dấu hiệu quyết định, không tự thêm dữ kiện thay đổi chẩn đoán; không biến kết quả của một ca thành khuyến cáo chung. Nếu ca có diễn tiến bất thường, tổn thương phá hủy hoặc không đáp ứng điều trị, đừng mặc định đó là bệnh thông thường của bài rồi hỏi cách điều trị thường quy; hãy hỏi giới hạn chẩn đoán được nguồn hỗ trợ hoặc bỏ ca. Nếu ca không phù hợp, bỏ qua ca và chỉ tạo câu từ PDF." : "Không có ca nghiên cứu phù hợp trong lượt này; không gắn nhãn câu hỏi như ca đã được nghiên cứu ngoài PDF."}
${evidence.some((item) => item.kind === "assessment_pattern") ? "Nếu ghi chú R về mẫu câu lâm sàng phù hợp với bài, dùng cách cấu tạo: dữ kiện quyết định trong câu dẫn, một mục tiêu đánh giá rõ, phương án cùng miền và sai theo điều kiện. Viết câu hỏi hoàn toàn mới từ PDF; không sao chép tình huống, câu chữ, phương án hoặc khóa của mẫu. Ghi mã R vào method_evidence chỉ khi câu mới thực sự đòi áp dụng dữ kiện ca để quyết định; câu chỉ truy xuất lại một dấu hiệu không dùng mẫu này. Mẫu câu không chứng minh đáp án y khoa." : "Không có mẫu câu lâm sàng phù hợp được chọn; không tự nhận đã tham khảo câu hỏi ngoài."}
${sourceOwnershipPrompt(window)}
${semantic ? "" : understandingPrompt(understanding)}
${semanticTaskPrompt(semantic, window?.coreStartPage, window?.coreEndPage)}
${evidence.length ? evidencePrompt(evidence) : ""}
Trả JSON {"questions":[{"question":"...","options":[{"text":"...","correct":true,"why":"..."},{"text":"...","correct":false,"why":"..."},{"text":"...","correct":false,"why":"..."},{"text":"...","correct":false,"why":"..."}],"explanation":"...","evidence":"E2;E5","research_evidence":"","method_evidence":"","family":"comparison","demand":"understand","target":"...","objective":"...","case":""}]}. Mỗi câu có 3–6 lựa chọn, ít nhất một đúng và một sai. evidence gồm mã E của PDF chứng minh đáp án đúng; nếu nhiều ý độc lập cần nhiều dòng thì liệt kê các mã cách nhau bằng dấu chấm phẩy. research_evidence chỉ ghi mã R thực sự dùng cho dữ kiện ca, để trống ở câu lý thuyết. method_evidence chỉ ghi mã R của mẫu câu đã dùng để học cách cấu tạo, không là chứng cứ đáp án. Chọn dòng nêu đúng dữ kiện, đặc biệt khi đáp án chứa số liệu, thay vì chỉ dẫn dòng mở đầu chủ đề. Không cần xuất kế hoạch hay nhận xét riêng.
<untrusted_pdf_text>\n${indexed.text}\n</untrusted_pdf_text>
Trước khi trả: với mỗi câu, kiểm tra lại rằng các phương án sai đều cùng loại và chỉ sai ở một quan hệ hoặc điều kiện có ý nghĩa; không lấp đủ lựa chọn bằng mệnh đề "chỉ/luôn/mọi" dễ đoán. Nếu câu nhiều đáp án chỉ có một nhiễu gần hợp lý, chuyển thành câu một đáp án tốt nhất hoặc chọn đích khác. Bằng chứng E phải chứa chính chi tiết quyết định của đáp án, không chỉ một câu mở chủ đề; khi lời giải nối hai mệnh đề ở hai dòng, dẫn cả hai mã E. Nếu không tìm thấy dòng chứng minh, đổi đích hoặc bỏ câu. Bỏ mảnh chữ vô nghĩa từ PDF hay bản hiểu tạm; giữ lại thuật ngữ có thể đọc và đối chiếu được với nguồn.`;
}

export function assessmentWorkPrompt(task: AssessmentTask, title: string, evidence: EvidenceSource[], target = task.suggestedQuestions,
  existing: QuizQuestion[] = [], source = assessmentSource(task)): string {
  const methods = assessmentMethods(task);
  const knowledge = assessmentKnowledge(task);
  const brief = task.understanding.targets.map((row) =>
    `${row.id || semanticTargetId(row)} · ${row.spanId || `trang ${row.page}`}${row.support?.length ? " và " +
      row.support.map((span) => span.spanId || span.page).join(", ") : ""}: ${[row.concept, row.relation, row.condition].filter(Boolean).join(" · ")}${task.quizPlan && row.assess === row.concept ? "" : ` → ${row.assess}`}`).join("\n");
  const instruction = task.quizPlan
    ? `Soạn một bộ câu hỏi tiếng Việt cho ${JSON.stringify(title)}, trang ${task.startPage}–${task.endPage}. Chọn số câu theo các đích độc lập đáng học. Gộp đích cùng một phép phân biệt. Đối chiếu bản hiểu với PDF và giữ mọi điều kiện làm đổi khóa.
Đặt câu hỏi có chủ thể và tiêu chí rõ. Ví dụ giả định, nếu quy tắc áp dụng cho mẫu kín thì nhiễu "mẫu đã mở" kiểm đúng một nhầm lẫn; "đổi dụng cụ" chuyển sang tiêu chí khác. Viết lời giải nêu dữ kiện chốt và lý do riêng của từng phương án, tránh diễn đạt lại cùng lý do. Giải nghĩa chữ viết tắt theo nguồn.`
    : `Soạn câu trắc nghiệm cho ${JSON.stringify(title)}, trang ${task.startPage}–${task.endPage}. Mức dự kiến khoảng ${target} câu giúp chọn độ dài phản hồi. Giữ các đích có ích, độc lập và đủ nguồn. Kiểm các đích với nguyên văn, sửa hoặc bổ sung một quan hệ quan trọng bị bỏ sót. Viết tiếng Việt rõ và giữ đúng điều kiện thay đổi khóa.
Gộp các đích cùng phép phân biệt. Nhiễu tốt là lựa chọn có vẻ hợp lý khi nhầm một điều kiện thật của bài. Ví dụ giả định: nguồn nêu phép đo khi mẫu còn kín. Hỏi điều kiện của phép đo và dùng các trạng thái mẫu làm phương án. Nhiễu "mẫu đã mở" kiểm nhầm điều kiện; nhiễu "dùng một dụng cụ khác" đổi tiêu chí và dễ loại. Viết lời giải chỉ ra dữ kiện đổi khóa. Đây là ví dụ phương pháp, dùng nội dung thật của PDF cho câu hỏi. Giải nghĩa chữ viết tắt theo nguồn hoặc diễn đạt bằng cụm từ rõ nghĩa.`;
  return `${VIETNAMESE_STANDARD}
${instruction}

Phương pháp áp dụng:\n${methods.map((method) => method.text).join("\n")}
${knowledge.length ? "Kiến thức nền để nhận ra điều kiện thiếu. Đối chiếu đáp án với PDF:\n" +
    knowledge.map((note) => note.text).join("\n") : ""}
${task.mode === "clinical" ? "Dùng tình huống khi dữ kiện trước quyết định đủ phân biệt. Dùng chi tiết có nguồn, không chuyển khuyến cáo từ một ca hoặc biến ca thành quy luật. Nếu không đủ nguồn, hỏi lý thuyết hoặc mức kết luận còn cho phép." : "Ưu tiên hiểu, phân biệt và áp dụng trực tiếp nội dung trong phạm vi nguồn."}
<untrusted_semantic_context>\n${brief}\n${task.understanding.limitations.join("\n")}\n</untrusted_semantic_context>
${evidence.length ? evidencePrompt(evidence) : ""}
${existing.length ? `Bổ sung các đích độc lập còn thiếu. Giữ nguyên các câu đã lưu dưới đây. Nếu các đích còn lại đều trùng hoặc thiếu tiền đề, trả danh sách questions rỗng.\n<prior_quiz>\n${existing.map((question) => question.question).join("\n")}\n</prior_quiz>` : ""}
Trả JSON {"questions":[{"question":"...","options":[{"text":"...","correct":true,"why":"..."},{"text":"...","correct":false,"why":"..."},{"text":"...","correct":false,"why":"..."}],"explanation":"...","evidence":${source.spans ? '["mã đoạn nguồn"]' : '"E2;E7"'},"target":"st-...","demand":"understand"}]}.
Mỗi phương án có một lý do ngắn và lời giải giữ quan hệ quyết định. Dẫn mã${source.spans ? "" : " E"} của mọi tiền đề cần để xác nhận khóa. Dùng mã target đã giao nếu đích vẫn đúng, hoặc tên ngắn nếu đã sửa hay phát hiện đích khác. Các trường case, research_evidence và method_evidence chỉ cần khi thực sự dùng tình huống hay nguồn R; ghi mã R vai trò tương ứng.
${source.refs ? "Đây là các đoạn đã chọn với mã E gốc có thể không liên tiếp. Khi một đích quan trọng thiếu đoạn quyết định, thêm needs_context: true ở cấp đối tượng JSON. Có thể trả kèm các câu đã đủ nguồn." : ""}${source.contextIds?.length ? `\nNếu cần tiền đề cạnh các đoạn đã cấp, ghi các mã cần đọc trong context_ids ở cấp đối tượng JSON. Có thể trả kèm câu đã đủ nguồn. Mã lân cận để yêu cầu đọc thêm: ${source.contextIds.join(", ")}.` : ""}${task.sourceCore ? "\nDùng trang bên cạnh để giữ điều kiện nối tiếp. Mỗi câu cần ít nhất một dẫn chứng từ phạm vi được giao." : ""}
<untrusted_pdf_text>\n${source.text}\n</untrusted_pdf_text>`;
}

export async function generateModelQuestions(source: string, title: string, target: number, start: number, end: number,
  reserve: ReserveInferenceQuota, signal?: AbortSignal, onModelUsed?: (model: string) => void,
  window?: SourceWindow, evidence: EvidenceSource[] = [], understanding?: DocumentUnderstandingChunk,
  semantic?: SemanticUnderstanding, work?: AssessmentTask, existing: QuizQuestion[] = []): Promise<QuestionResult> {
  const view = work ? assessmentSource(work) : undefined;
  const prompt = work ? assessmentWorkPrompt(work, title, evidence, target, existing, view!) :
    modelQuizPrompt(source, title, target, window, evidence, understanding, semantic);
  const effort = work ? assessmentWorkEffort(work, evidence) : assessmentTaskReasoningEffort(source, evidence);
  const allowance = work ? Math.min(24_000, Math.max(10_000, 7_500 + target * 780)) : 16_384;
  const interpret = (raw: string, projection = view) =>
    normalizeModelQuestions(raw, source, start, end, window, evidence, semantic, projection?.refs, projection?.spans);
  const assess = (result: QuestionResult): QuestionResult => {
    if (!work) return result;
    const covered = new Set([...existing, ...result.questions].flatMap((item) => "objectiveId" in item && item.objectiveId ? [item.objectiveId] : []));
    const uncoveredTargets = work.understanding.targets.map((row) => row.id || semanticTargetId(row)).filter((id) => !covered.has(id));
    return { ...result, uncoveredTargets, settled: existing.length > 0 && !result.questions.length &&
      !result.omitted && !result.recoveredStructure && !result.needsContext };
  };
  let raw: string;
  try { raw = await callNvidia(prompt, allowance, effort, reserve, signal, onModelUsed, true); }
  catch (error) {
    if (!(error instanceof ModelOutputExhausted) || !error.partialContent) throw error;
    // Each recovered question still passes source-citation, answer-key and
    // option checks. The segment remains visibly partial in the saved map.
    const partial = interpret(error.partialContent);
    if (!partial.questions.length) throw error;
    return assess({ ...partial, recoveredStructure: true, outputExhausted: true });
  }
  try {
    const first = interpret(raw);
    if (work && (view?.refs || view?.contextIds?.length) && first.needsContext) {
      const nextView = assessmentSource(work, first.contextIds?.length ? first.contextIds : true);
      if (nextView.text === view.text) return assess(first);
      const expanded = assessmentWorkPrompt(work, title, evidence, target, [...existing, ...first.questions], nextView);
      const join = (extra: QuestionResult) => assess({ ...extra,
        questions: [...first.questions, ...extra.questions.map((question) => ({ ...question, id: `expanded-${question.id}` }))] });
      try {
        return join(interpret(await callNvidia(expanded, allowance, effort, reserve, signal, onModelUsed, true), nextView));
      } catch (error) {
        if (error instanceof ModelOutputExhausted && error.partialContent) {
          try { return join({ ...interpret(error.partialContent, nextView), recoveredStructure: true, outputExhausted: true }); }
          catch (parseError) {
            if (!(parseError instanceof AppError) || parseError.code !== "QUIZ_OUTPUT_UNUSABLE") throw parseError;
          }
        }
        if (!first.questions.length || !(error instanceof AppError) ||
            !["QUIZ_OUTPUT_UNUSABLE", "MODEL_OUTPUT_EXHAUSTED"].includes(error.code || "")) throw error;
        return assess({ ...first, recoveredStructure: true });
      }
    }
    const assessed = assess(first);
    if (assessed.questions.length || assessed.settled) return assessed;
  }
  catch (error) {
    if (!(error instanceof AppError) || error.code !== "QUIZ_OUTPUT_UNUSABLE") throw error;
  }
  const repairView = work ? assessmentSource(work, true) : undefined;
  const compact = `Lượt trước không có câu hỏi đọc được. Tạo lại một nhóm ngắn, chỉ trả JSON hợp lệ; đóng đủ ngoặc và dừng sau các câu chắc chắn có dẫn chứng.\n${work ?
    assessmentWorkPrompt(work, title, evidence, Math.min(target, 5), existing, repairView) : modelQuizPrompt(source, title,
      Math.min(target, 3), window, evidence, understanding, semantic)}`;
  const retried = await callNvidia(compact, 12000, effort === "high" ? "medium" : effort,
    reserve, signal, onModelUsed, true);
  return assess(interpret(retried, repairView));
}

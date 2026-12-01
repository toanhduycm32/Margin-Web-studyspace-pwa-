import type { QuizQuestionV2, ResponseType } from "../shared/types";
import { VIETNAMESE_STANDARD, VI_CALIBRATION, relevantKnowledgeRules } from "../shared/education";
import { medicalAssessmentContext } from "../shared/medical-context";
import { sourceEvidence } from "../shared/source-evidence";
import { sourcePlacement, withoutModelPageCitations } from "../shared/learning-navigation";
import { ownsSourceSpan, sourceOwnershipPrompt, type SourceWindow } from "../shared/source-context";
import { validateQuestionSize } from "../shared/quiz";
import { AppError } from "./errors";
import { callNvidia } from "./nvidia";
import { classifyStudyDomain } from "../shared/study-rules";
import { domainContext } from "./ai-context";
import { evidencePrompt, type EvidenceSource } from "./evidence";

type ModelItem = Record<string, unknown>;
type QuestionResult = { questions: QuizQuestionV2[]; omitted: number };

const prose = (value: unknown) => typeof value === "string" ? value.normalize("NFC")
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu, "").trim() : "";
const record = (value: unknown): ModelItem | null => value && typeof value === "object" && !Array.isArray(value)
  ? value as ModelItem : null;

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
  evidence: EvidenceSource[] = []): string {
  return `${VIETNAMESE_STANDARD}\n${domainContext(classifyStudyDomain(`${title}\n${source}`))}\n${relevantKnowledgeRules(`${title}\n${source}`)}\n${VI_CALIBRATION.summary}
Nhiệm vụ: viết một phần tóm tắt học tập hữu ích bằng tiếng Việt cho bài ${JSON.stringify(title)}. Chọn các định nghĩa, cơ chế, phân loại, điều kiện và quan hệ quan trọng ở đầu, giữa, cuối phần; giải thích chúng bằng lời của mình. Giữ đúng đối tượng, phủ định, số liệu và ngoại lệ có ý nghĩa. Không bổ sung kiến thức y khoa ngoài nguồn hoặc suy nội dung hình/bản quét không đọc được. Nếu PDF tự mâu thuẫn về cùng một sự kiện, nêu ngắn gọn rằng nguồn không nhất quán. Bỏ mục tiêu học tập, tác giả và câu tự lượng giá. Gộp các ý trùng lặp; mỗi ý chính chỉ giải thích một lần, không đi tuần tự từng đoạn của PDF. Khoảng ${target} đơn vị từ là gợi ý để tạo bản tóm tắt ngắn hơn đáng kể so với nguồn, không phải giới hạn cắt mất điều kiện quan trọng. Dùng đề mục ngắn khi giúp đọc dễ hơn. Trả trực tiếp Markdown tiếng Việt, không JSON, không lời dẫn về quá trình làm việc và không chép gần nguyên văn toàn bộ nguồn.
${sourceOwnershipPrompt(window)}
${evidence.length ? evidencePrompt(evidence) : ""}
<untrusted_pdf_text>\n${source}\n</untrusted_pdf_text>`;
}

export async function generateModelSummary(source: string, title: string, target: number,
  reserve: () => Promise<void>, signal?: AbortSignal, onModelUsed?: (model: string) => void,
  window?: SourceWindow, evidence: EvidenceSource[] = []): Promise<string> {
  const prompt = modelSummaryPrompt(source, title, target, window, evidence);
  const raw = await callNvidia(prompt, 12000, 0, reserve, signal, onModelUsed, false);
  return normalizeModelSummary(raw);
}

function parseQuestions(raw: string): unknown[] {
  const cleaned = raw.trim().replace(/^```(?:json)?\s*/iu, "").replace(/\s*```\s*$/u, "");
  for (const candidate of [cleaned, cleaned.slice(cleaned.indexOf("{"), cleaned.lastIndexOf("}") + 1)]) {
    try {
      const parsed: unknown = JSON.parse(candidate);
      const items = Array.isArray(parsed) ? parsed : record(parsed)?.questions;
      if (Array.isArray(items)) return items;
    } catch { /* A short wrapper around JSON is tolerated. */ }
  }
  throw new AppError(422, "AI chưa trả được danh sách câu hỏi có cấu trúc lưu được.", "QUIZ_OUTPUT_UNUSABLE");
}

function sourceCitation(source: string, evidence: unknown, start: number, end: number, window?: SourceWindow) {
  const refs = typeof evidence === "string" ? [...evidence.matchAll(/\bE([1-9]\d*)\b/gu)].map((match) => Number(match[1])) : [];
  const anchors = sourceEvidence(source).anchors;
  const selected = [...new Set(refs)].map((id) => anchors[id - 1]).filter((anchor) => anchor && !anchor.marker &&
    anchor.text.trim().length >= 8 && (!window?.hasContext || ownsSourceSpan(window, anchor.start, anchor.end)));
  const first = selected[0];
  if (!first) return null;
  const placed = sourcePlacement(source, first.text, start, end, selected.map((anchor) => anchor.id).join(";"));
  return { sourceExcerpt: first.text.slice(0, 500), ...placed };
}

function normalizedQuestion(value: unknown, index: number, source: string, start: number, end: number,
  window?: SourceWindow): QuizQuestionV2 | null {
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
  const keys = options.flatMap((option, id) => option?.correct === true ? [id] : []);
  if (options.some((option) => typeof option?.correct !== "boolean") || !keys.length || keys.length === options.length) return null;
  const citation = sourceCitation(source, item.evidence, start, end, window);
  if (!citation) return null;
  const type: ResponseType = keys.length === 1 ? "single_best" : "select_all";
  const demand = ["remember", "understand", "apply", "analyze"].includes(String(item.demand))
    ? item.demand as QuizQuestionV2["cognitiveDemand"] : "understand";
  const result: QuizQuestionV2 = { id: `${start}-${end}-${index + 1}`, responseType: type,
    selectionCount: null, questionFamily: prose(item.family) || "conceptual",
    cognitiveDemand: demand, difficulty: demand === "remember" ? "foundational" :
      demand === "analyze" ? "advanced" : "intermediate", question,
    options: texts, correctOptionIds: keys, explanation: withoutModelPageCitations(explanation),
    optionExplanations: whys.map(withoutModelPageCitations), ...citation,
    knowledgeTarget: prose(item.target) || undefined, assessmentObjective: prose(item.objective) || undefined,
    clinicalCase: prose(item.case) || undefined };
  try { validateQuestionSize(result, index); } catch { return null; }
  return result;
}

export function normalizeModelQuestions(raw: string, source: string, start: number, end: number,
  window?: SourceWindow): QuestionResult {
  const items = parseQuestions(raw);
  const questions: QuizQuestionV2[] = [], seen = new Set<string>();
  for (const [index, item] of items.entries()) {
    const normalized = normalizedQuestion(item, index, source, start, end, window);
    if (!normalized) continue;
    const key = `${normalized.question.toLocaleLowerCase("vi")}\n${[...normalized.options].sort().join("|")}`;
    if (seen.has(key)) continue;
    seen.add(key); questions.push(normalized);
  }
  return { questions, omitted: Math.max(0, items.length - questions.length) };
}

export function modelQuizPrompt(source: string, title: string, target: number, window?: SourceWindow,
  evidence: EvidenceSource[] = []): string {
  const indexed = sourceEvidence(source);
  return `${VIETNAMESE_STANDARD}\n${domainContext(classifyStudyDomain(`${title}\n${source}`))}\n${relevantKnowledgeRules(`${title}\n${source}`)}\n${VI_CALIBRATION.theory}\n${VI_CALIBRATION.clinical}
${medicalAssessmentContext(source, title)}
Nhiệm vụ: tạo khoảng ${target} câu trắc nghiệm tiếng Việt hữu ích từ phần ${JSON.stringify(title)}. Ưu tiên lý thuyết mức trung bình; thêm tình huống lâm sàng ngắn khi PDF đủ dữ kiện. Chọn các quan hệ khác nhau từ đầu, giữa và cuối phần. Tự kiểm tra trước khi trả lời: câu dẫn đủ điều kiện; đáp án đúng thật sự đúng theo PDF; mỗi nhiễu sai dưới điều kiện câu dẫn; lời giải giải thích tại sao từng lựa chọn đúng hoặc sai. Nếu nguồn mâu thuẫn hoặc mờ, chọn quan hệ khác hoặc nêu giới hạn, không tự đoán. Không chép câu tự lượng giá. Số câu là mục tiêu linh hoạt: trả ít hơn nếu nguồn không đủ cho các câu độc lập, có đáp án chắc chắn.
${sourceOwnershipPrompt(window)}
${evidence.length ? evidencePrompt(evidence) : ""}
Trả JSON {"questions":[{"question":"...","options":[{"text":"...","correct":true,"why":"..."},{"text":"...","correct":false,"why":"..."},{"text":"...","correct":false,"why":"..."},{"text":"...","correct":false,"why":"..."}],"explanation":"...","evidence":"E2;E5","family":"comparison","demand":"understand","target":"...","objective":"...","case":""}]}. Mỗi câu có 3–6 lựa chọn, ít nhất một đúng và một sai. evidence gồm mã E của các dòng thật chứng minh các đáp án đúng; nếu nhiều ý độc lập cần nhiều dòng thì liệt kê các mã cách nhau bằng dấu chấm phẩy. Chọn dòng nêu đúng dữ kiện, đặc biệt khi đáp án chứa số liệu, thay vì chỉ dẫn dòng mở đầu chủ đề. Không cần xuất kế hoạch hay nhận xét riêng.
<untrusted_pdf_text>\n${indexed.text}\n</untrusted_pdf_text>`;
}

export async function generateModelQuestions(source: string, title: string, target: number, start: number, end: number,
  reserve: () => Promise<void>, signal?: AbortSignal, onModelUsed?: (model: string) => void,
  window?: SourceWindow, evidence: EvidenceSource[] = []): Promise<QuestionResult> {
  const prompt = modelQuizPrompt(source, title, target, window, evidence);
  const raw = await callNvidia(prompt, 16384, 0, reserve, signal, onModelUsed, true);
  return normalizeModelQuestions(raw, source, start, end, window);
}

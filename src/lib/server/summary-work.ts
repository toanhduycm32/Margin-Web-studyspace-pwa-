import type { DocumentSection, SummaryStudyBlock } from "../shared/types";
import { indexDocumentSource } from "../shared/document-source";
import { VIETNAMESE_STANDARD } from "../shared/education";
import { hasVisibleCorruption, polishMedicalTypography } from "../shared/medical-typography";
import { classifyStudyDomain } from "../shared/study-rules";
import { domainContext } from "./ai-context";
import { assessmentKnowledge } from "./assessment-methods";
import { AppError } from "./errors";
import { callNvidia, ModelOutputExhausted } from "./nvidia";
import { readModelList } from "./model-output";
import { semanticTargetId, type SemanticUnderstanding } from "./semantic-understanding";

function summaryContext(source: string, understanding: SemanticUnderstanding) {
  const blocks = indexDocumentSource(source).flatMap((page) => page.blocks)
    .filter((block) => block.kind !== "excluded" && block.kind !== "unreadable");
  const byId = new Map(blocks.map((block, index) => [block.id, { block, index }]));
  const targets = understanding.targets.flatMap((target) => {
    const ids = [...new Set([...(target.blockIds || []), ...(target.support || []).flatMap((part) => part.blockIds)])]
      .filter((id) => byId.has(id));
    return target.sourceExcerpt && ids.length ? [{ target, ids }] : [];
  });
  return { blocks, byId, targets };
}

export function summaryWorkPrompt(source: string, section: DocumentSection, wordTarget: number,
  understanding: SemanticUnderstanding, disputedPages: number[]) {
  const { blocks, targets } = summaryContext(source, understanding);
  const synthesis = targets.some(({ target }) => target.intent === "mechanism" || target.support?.length)
    ? "Giải thích chuỗi nguyên nhân, điều kiện và hệ quả trong cùng đoạn khi nguồn cho phép. Dẫn đủ các khối cần thiết để thấy quan hệ, kể cả khi cách nhau một trang." : "";
  const clinical = targets.some(({ target }) => target.intent === "clinical")
    ? "Giữ riêng dữ kiện quan sát, chẩn đoán phân biệt và quyết định được trình bày trong nguồn. Ghi phạm vi áp dụng và mốc thời gian nếu chúng đổi ý nghĩa." : "";
  const context = targets.map(({ target, ids }) =>
    `${target.id || semanticTargetId(target)} [${ids.join(", ")}] ${target.concept}`).join("\n");
  const knowledge = assessmentKnowledge({ understanding }).map((note) => note.text).join("\n");
  return `${VIETNAMESE_STANDARD}
${domainContext(classifyStudyDomain(`${section.title}\n${source}`))}
Viết tóm tắt học tập bằng tiếng Việt cho phần được cung cấp của bài ${JSON.stringify(section.title)}.
Giữ thứ tự vấn đề và các đề mục có giá trị của bài. Tổng hợp những ý lặp cùng một lần. Trình bày định nghĩa, cơ chế, điều kiện, ngoại lệ và số liệu cần thiết để người học hiểu vì sao. Độ dài khoảng ${wordTarget} từ là gợi ý, có thể dài hơn nếu cần giữ quan hệ. Dùng câu văn tự nhiên và tránh chữ viết tắt chưa được giải nghĩa.
${synthesis}
${clinical}
${disputedPages.length ? `Trang ${disputedPages.join(", ")} có các mốc tuổi mâu thuẫn cho cùng sự kiện. Nêu sự không nhất quán hoặc bỏ chi tiết mâu thuẫn nếu không thiết yếu.` : ""}
Đối chiếu bản hiểu với PDF. Giữ ý quan trọng bị bỏ sót và sửa diễn giải sai theo nguồn. Chỉ tóm tắt phần chữ đọc được. Kiến thức nền giúp nhận ra điều kiện cần giữ, còn mệnh đề trong tóm tắt phải truy được về PDF.
<professional_background>\n${knowledge}\n</professional_background>
<untrusted_semantic_context>\n${context}\n${understanding.limitations.join("\n")}\n</untrusted_semantic_context>
Trả JSON {"blocks":[{"heading":"đề mục ngắn hoặc để trống","text":"đoạn giải thích hoàn chỉnh hoặc danh sách Markdown","sources":["p4b2","p5b1"]}]}. Gắn các mã khối chứng minh ý chính của từng đoạn. Ghi nguồn bằng mã được cung cấp. Không đưa mã hay lời dẫn về quy trình vào nội dung người học.
<untrusted_pdf_text>\n${blocks.map((block) => `[${block.id}] ${block.text}`).join("\n\n")}\n</untrusted_pdf_text>`;
}

export function normalizeSummaryWork(raw: string, source: string, understanding: SemanticUnderstanding) {
  const { byId } = summaryContext(source, understanding);
  const { items, recovered } = readModelList(raw, "blocks");
  const output: Array<{ value: SummaryStudyBlock; index: number }> = [];
  const seen = new Set<string>();
  let omitted = 0;
  for (const item of items) {
    const row = item && typeof item === "object" ? item as { heading?: unknown; text?: unknown; sources?: unknown } : {};
    const heading = typeof row.heading === "string" ? polishMedicalTypography(row.heading).replace(/[\r\n]+/gu, " ").trim() : "";
    const text = typeof row.text === "string" ? polishMedicalTypography(row.text).trim() : "";
    const refs = Array.isArray(row.sources) ? [...new Set(row.sources)].map((id) =>
      typeof id === "string" ? byId.get(id) : undefined) : [];
    if (!text || !refs.length || refs.some((ref) => !ref) || hasVisibleCorruption(`${heading} ${text}`, source)) {
      omitted++;
      continue;
    }
    const anchors = refs.flatMap((ref) => ref ? [ref] : []).sort((a, b) => a.index - b.index);
    const unique = text.normalize("NFC").replace(/\s+/gu, " ");
    if (seen.has(unique)) continue;
    seen.add(unique);
    output.push({ index: anchors[0].index, value: { heading: heading || undefined, text,
      sources: anchors.map(({ block }) => ({ page: block.page, blockId: block.id })) } });
  }
  return { blocks: output.sort((a, b) => a.index - b.index).map(({ value }) => value), omitted, recovered };
}

export async function generateSummaryWork(source: string, section: DocumentSection, wordTarget: number,
  understanding: SemanticUnderstanding, disputedPages: number[], reserve: () => Promise<void>,
  signal?: AbortSignal, onModelUsed?: (model: string) => void) {
  const verified = understanding.targets.filter((target) => target.sourceExcerpt && target.blockIds?.length);
  const desired = Math.min(1800, Math.max(wordTarget, verified.length * 24));
  const prompt = summaryWorkPrompt(source, section, desired, understanding, disputedPages);
  const relations = understanding.targets.filter((target) =>
    target.sourceExcerpt && target.intent === "mechanism" && target.support?.some((span) => span.page !== target.page));
  const effort = relations.length >= 2 ? "medium" : "low";
  const allowance = Math.min(16_000, Math.max(6000, 4500 + desired * 5));
  const interpret = (raw: string) => normalizeSummaryWork(raw, source, understanding);
  const synthesize = async (instructions: string) => {
    try { return interpret(await callNvidia(instructions, allowance, effort, reserve, signal, onModelUsed, true)); }
    catch (error) {
      if (!(error instanceof ModelOutputExhausted)) throw error;
      return { ...interpret(error.partialContent), recovered: true };
    }
  };
  let result = await synthesize(prompt);
  if (result.blocks.length) return result;
  const retry = "Lượt trước chưa có đoạn với mã nguồn đúng. Trả một danh sách JSON khép kín các đoạn hoàn chỉnh, mỗi đoạn có mã khối PDF tương ứng.\n";
  result = await synthesize(retry + prompt);
  if (!result.blocks.length) throw new AppError(422, "Phần tóm tắt chưa có đoạn gắn được nguồn PDF.", "SUMMARY_OUTPUT_UNUSABLE");
  return result;
}

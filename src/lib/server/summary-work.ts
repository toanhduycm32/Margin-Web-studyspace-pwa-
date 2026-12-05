import type { DocumentSection, SummaryStudyBlock } from "../shared/types";
import { indexDocumentSource } from "../shared/document-source";
import { VIETNAMESE_STANDARD } from "../shared/education";
import { hasVisibleCorruption, polishMedicalTypography } from "../shared/medical-typography";
import { classifyStudyDomain } from "../shared/study-rules";
import { domainContext } from "./ai-context";
import { assessmentKnowledge } from "./assessment-methods";
import { AppError } from "./errors";
import { callNvidia, ModelOutputExhausted } from "./nvidia";
import type { ReserveInferenceQuota } from "./ai-admission";
import { readModelList } from "./model-output";
import type { SemanticUnderstanding } from "./semantic-understanding";
import { sourceOwnershipPrompt, type SourceWindow } from "../shared/source-context";
import { SOURCE_SPAN_FORMAT, sourceCatalog } from "../shared/source-catalog";

function continuationExcerpt(value: string, fromPreviousPage: boolean) {
  const boundaries = [...value.matchAll(/[.!?](?:[”"’)\]]+)?(?=\s|$)/gu)];
  const boundary = fromPreviousPage ? boundaries.at(-2) : boundaries[1];
  if (!boundary) return value;
  const cut = boundary.index + boundary[0].length;
  return fromPreviousPage ? value.slice(cut).trimStart() : value.slice(0, cut);
}

function summaryContext(source: string, understanding: SemanticUnderstanding, window?: SourceWindow) {
  const indexed = understanding.format === SOURCE_SPAN_FORMAT;
  const catalog = indexed ? sourceCatalog(source, window?.hasContext ?
    { startPage: window.coreStartPage, endPage: window.coreEndPage } : undefined) : undefined;
  const blocks = indexDocumentSource(source).flatMap((page) => page.blocks)
    .filter((block) => block.kind !== "excluded" && block.kind !== "unreadable")
    .filter((block, index, rows) => !window?.hasContext ||
      (block.page >= window.coreStartPage && block.page <= window.coreEndPage) ||
      (block.page < window.coreStartPage ? rows[index + 1]?.continuesPrevious : block.continuesPrevious));
  const spansByBlock = new Map<string, Array<{ id: string; text: string }>>();
  for (const span of catalog?.spans.values() || []) {
    const spans = spansByBlock.get(span.blockId) || [];
    spans.push(span);
    spansByBlock.set(span.blockId, spans);
  }
  const byId = new Map<string, { block: (typeof blocks)[number]; index: number; spanId?: string; text: string }>();
  const visible = blocks.flatMap((block) => {
    const adjacent = window?.hasContext && (block.page < window.coreStartPage || block.page > window.coreEndPage);
    if (!indexed) return [{ block, id: block.id, text: adjacent
      ? continuationExcerpt(block.text, block.page < window.coreStartPage) : block.text }];
    return (spansByBlock.get(block.id) || []).map((span) => ({ block, id: span.id, text: span.text }));
  });
  visible.forEach(({ block, id, text }, index) => byId.set(id, { block, index, text, ...(indexed ? { spanId: id } : {}) }));
  const targets = understanding.targets.flatMap((target) => {
    const references = indexed ? [target.spanId, ...(target.support || []).map((part) => part.spanId)] :
      [...(target.blockIds || []), ...(target.support || []).flatMap((part) => part.blockIds)];
    const ids = [...new Set(references)].filter((id): id is string => !!id)
      .filter((id) => byId.has(id));
    return target.sourceExcerpt && ids.length ? [{ target, ids }] : [];
  });
  return { visible, byId, targets, indexed };
}

export function summaryWorkPrompt(source: string, section: DocumentSection, wordTarget: number,
  understanding: SemanticUnderstanding, disputedPages: number[], existing: SummaryStudyBlock[] = [], window?: SourceWindow) {
  const { visible, targets, indexed } = summaryContext(source, understanding, window);
  const synthesis = targets.some(({ target }) => target.intent === "mechanism" || target.support?.length)
    ? "Giải thích chuỗi nguyên nhân, điều kiện và hệ quả trong cùng đoạn khi nguồn cho phép. Dẫn đủ các khối cần thiết để thấy quan hệ, kể cả khi cách nhau một trang." : "";
  const clinical = targets.some(({ target }) => target.intent === "clinical")
    ? "Giữ riêng dữ kiện quan sát, chẩn đoán phân biệt và quyết định được trình bày trong nguồn. Ghi phạm vi áp dụng và mốc thời gian nếu chúng đổi ý nghĩa." : "";
  const context = targets.map(({ target, ids }) =>
    `[${ids.join(", ")}] ${[target.concept, target.relation, target.condition].filter(Boolean).join(" · ")}`).join("\n");
  const knowledge = assessmentKnowledge({ understanding }).map((note) => note.text).join("\n");
  return `${VIETNAMESE_STANDARD}
${domainContext(classifyStudyDomain(`${section.title}\n${source}`))}
Viết tóm tắt học tập bằng tiếng Việt cho phần được cung cấp của bài ${JSON.stringify(section.title)}.
Theo mạch đề mục của bài, nhóm các đoạn giải thích cùng một ý. Mở bằng điều người học cần hiểu, rồi giải thích cơ chế hoặc quan hệ làm sáng tỏ điều đó. Giữ chủ thể, phạm vi, phủ định, điều kiện, ngoại lệ và số liệu có thể đổi cách hiểu. Ví dụ giả định: một trang nói phép đo áp dụng khi mẫu còn kín, trang sau nêu ngoại lệ cho mẫu đã đông. Đoạn tốt giải thích cả hai điều kiện và dẫn hai khối. Câu "phép đo dùng với mọi mẫu kín" làm mất ngoại lệ. Dùng nguyên tắc này với nội dung thật của PDF. Khoảng ${wordTarget} từ giúp điều chỉnh độ sâu. Viết tiếng Việt tự nhiên và giải nghĩa chữ viết tắt ở lần dùng đầu theo tài liệu.
${synthesis}
${clinical}
${disputedPages.length ? `Trang ${disputedPages.join(", ")} có các mốc tuổi mâu thuẫn cho cùng sự kiện. Nêu sự không nhất quán hoặc bỏ chi tiết mâu thuẫn nếu không thiết yếu.` : ""}
Đối chiếu bản hiểu với PDF. Giữ ý quan trọng bị bỏ sót và sửa diễn giải sai theo nguồn. Chỉ tóm tắt phần chữ đọc được. Kiến thức nền giúp nhận ra điều kiện cần giữ, còn mệnh đề trong tóm tắt phải truy được về PDF.
${sourceOwnershipPrompt(window)}
${window?.hasContext ? "Nếu một câu bắt đầu ở phần nguồn trước, dùng nó để giải thích ý mới trong phần này và gộp các ý chỉ nối tiếp cùng mệnh đề. Dẫn cả hai nơi nếu cần để chứng minh một ý thuộc phần được giao." : ""}
${existing.length ? `Bổ sung ý học quan trọng còn thiếu. Các đoạn dưới đây đã lưu, giữ nguyên. Nếu không còn ý cần bổ sung, trả blocks rỗng.\n<prior_summary>\n${existing.map((block) => block.text).join("\n")}\n</prior_summary>` : ""}
<professional_background>\n${knowledge}\n</professional_background>
<untrusted_semantic_context>\n${context}\n${understanding.limitations.join("\n")}\n</untrusted_semantic_context>
Trả JSON {"blocks":[{"heading":"đề mục ngắn hoặc để trống","text":"đoạn giải thích hoàn chỉnh hoặc danh sách Markdown","sources":${indexed ? '["mã đoạn nguồn"]' : '["p4b2","p5b1"]'}}]}. Gắn các mã ${indexed ? "đoạn" : "khối"} chứng minh ý chính của từng đoạn. Ghi nguồn bằng mã được cung cấp. Không đưa mã hay lời dẫn về quy trình vào nội dung người học.
<untrusted_pdf_text>\n${visible.map(({ id, text }) => `[${id}] ${text}`).join("\n\n")}\n</untrusted_pdf_text>`;
}

export function normalizeSummaryWork(raw: string, source: string, understanding: SemanticUnderstanding, window?: SourceWindow) {
  const { byId } = summaryContext(source, understanding, window);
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
    if (!text || !refs.length || refs.some((ref) => !ref) ||
        (window?.hasContext && !refs.some((ref) => ref && ref.block.page >= window.coreStartPage && ref.block.page <= window.coreEndPage)) ||
        hasVisibleCorruption(`${heading} ${text}`, source)) {
      omitted++;
      continue;
    }
    const anchors = refs.flatMap((ref) => ref ? [ref] : []).sort((a, b) => a.index - b.index);
    const unique = text.normalize("NFC").replace(/\s+/gu, " ");
    if (seen.has(unique)) continue;
    seen.add(unique);
    output.push({ index: anchors[0].index, value: { heading: heading || undefined, text,
      sources: anchors.map(({ block, spanId }) => ({ page: block.page, blockId: block.id, ...(spanId ? { spanId } : {}) })) } });
  }
  return { blocks: output.sort((a, b) => a.index - b.index).map(({ value }) => value), omitted, recovered };
}

export async function generateSummaryWork(source: string, section: DocumentSection, wordTarget: number,
  understanding: SemanticUnderstanding, disputedPages: number[], reserve: ReserveInferenceQuota,
  signal?: AbortSignal, onModelUsed?: (model: string) => void, existing: SummaryStudyBlock[] = [], window?: SourceWindow) {
  const verified = understanding.targets.filter((target) => target.sourceExcerpt && target.blockIds?.length);
  const desired = Math.min(1800, Math.max(wordTarget, verified.length * 24));
  const prompt = summaryWorkPrompt(source, section, desired, understanding, disputedPages, existing, window);
  const relations = understanding.targets.filter((target) =>
    target.sourceExcerpt && target.intent === "mechanism" && target.support?.some((span) => span.page !== target.page));
  const effort = relations.length >= 2 ? "medium" : "low";
  const allowance = Math.min(16_000, Math.max(6000, 4500 + desired * 5));
  const interpret = (raw: string) => normalizeSummaryWork(raw, source, understanding, window);
  const synthesize = async (instructions: string) => {
    try { return interpret(await callNvidia(instructions, allowance, effort, reserve, signal, onModelUsed, true)); }
    catch (error) {
      if (!(error instanceof ModelOutputExhausted)) throw error;
      return { ...interpret(error.partialContent), recovered: true };
    }
  };
  let result = await synthesize(prompt);
  const usable = () => result.blocks.length > 0 || (existing.length > 0 && !result.recovered && !result.omitted);
  if (usable()) return result;
  const retry = "Lượt trước chưa có đoạn với mã nguồn đúng. Trả một danh sách JSON khép kín các đoạn hoàn chỉnh, mỗi đoạn có mã khối PDF tương ứng.\n";
  result = await synthesize(retry + prompt);
  if (!usable()) throw new AppError(422, "Phần tóm tắt chưa có đoạn gắn được nguồn PDF.", "SUMMARY_OUTPUT_UNUSABLE");
  return result;
}

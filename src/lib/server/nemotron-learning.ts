import type { DocumentSection, QuizQuestion, SummaryStudyBlock } from "../shared/types";
import { VIETNAMESE_STANDARD, relevantKnowledgeRules } from "../shared/education";
import { NEMOTRON_COMPACT_PLAN, NEMOTRON_LEARNING_PLAN, QUIZ_PLAN_REVISION, type NemotronLearningPlan } from "../shared/limits";
import { classifyStudyDomain } from "../shared/study-rules";
import { SOURCE_SPAN_FORMAT, sourceCatalog } from "../shared/source-catalog";
import { sourceOwnershipPrompt, type SourceWindow } from "../shared/source-context";
import { domainContext, professionalLearningContext } from "./ai-context";
import type { ReserveInferenceQuota } from "./ai-admission";
import { evidencePrompt, type EvidenceSource } from "./evidence";
import { AppError } from "./errors";
import { readModelList } from "./model-output";
import { normalizeModelQuestions } from "./model-centric-generation";
import { callNvidia, ModelOutputExhausted, NEMOTRON_MODEL } from "./nvidia";
import { parseSemantic, type SemanticUnderstanding } from "./semantic-understanding";
import { normalizeSummaryWork } from "./summary-work";

type LearningWindow = {
  kind: "quiz" | "summary";
  window: SourceWindow;
  section: DocumentSection;
  wordTarget?: number;
  disputedPages: number[];
};
type Options = {
  evidence: EvidenceSource[];
  existing: (QuizQuestion | SummaryStudyBlock)[];
  revision: number;
  executionPlan: NemotronLearningPlan;
};

function exactSourceIds(catalog: ReturnType<typeof sourceCatalog>) {
  const keys = [...catalog.spans.keys()];
  const indices = new Map(keys.map((id, index) => [id, index]));
  return (value: unknown) => (Array.isArray(value) ? value : [value]).flatMap((reference) => {
    if (typeof reference !== "string") return [reference];
    const id = reference.trim().replace(/^\[([^\[\]]+)\]$/u, "$1");
    if (catalog.spans.has(id)) return [id];
    const range = /^(p\d+b\d+(?:s\d+)?)\s*[-–]\s*(p\d+b\d+(?:s\d+)?)$/u.exec(id);
    const first = range ? indices.get(range[1]) : undefined;
    const last = range ? indices.get(range[2]) : undefined;
    // Only a short, ordered range on one page is an unambiguous reference to
    // the exact visible spans. Leave invalid IDs for the normalizers to reject.
    if (range && first !== undefined && last !== undefined && first <= last && last - first < 8 &&
        catalog.spans.get(range[1])!.page === catalog.spans.get(range[2])!.page) return keys.slice(first, last + 1);
    return [id];
  });
}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function readerProse(value: unknown, spans: ReturnType<typeof sourceCatalog>["spans"], citedPages: Set<number>) {
  if (typeof value !== "string") return value;
  const readable = value.replace(/(?<![\p{L}\p{N}_])(?:(?:mã đoạn|đoạn|trang)\s+)?\[?(p\d+b\d+(?:s\d+)?)(?:\s*[-–—]\s*(p\d+b\d+(?:s\d+)?))?\]?(?![\p{L}\p{N}_])/giu,
    (original, start: string, end?: string) => {
      const first = spans.get(start.toLowerCase())?.page;
      const last = end ? spans.get(end.toLowerCase())?.page : first;
      if (!first || !last || first > last) return original;
      return first === last ? `trang ${first}` : `trang ${first}–${last}`;
    });
  // Drop duplicate inline citation lists when the same links will be rendered
  // from this item's verified references. Preserve scientific parentheticals.
  return readable.replace(/[ \t]*\((trang \d+(?:\s*[,;]\s*trang \d+)*)\)/giu,
    (original, list: string) => [...list.matchAll(/\d+/gu)].every(([page]) => citedPages.has(Number(page))) ? "" : original);
}

function parseNemotronWindow(raw: string, input: LearningWindow, evidence: EvidenceSource[],
  catalog: ReturnType<typeof sourceCatalog>, exhausted: boolean, professional: boolean) {
  const { kind, section, window } = input;
  const source = window.text;
  const startPage = window.coreStartPage, endPage = window.coreEndPage;
  const scope = { startPage, endPage, section, text: window.coreText };
  const expand = exactSourceIds(catalog);
  let envelope: Record<string, unknown> = {};
  try { envelope = object(JSON.parse(raw)); } catch { /* Read complete siblings from a truncated response. */ }
  const targetList = readModelList(raw, "targets");
  const targets = targetList.items.map((item) => {
    const row = object(item);
    const [e, ...rest] = expand(row.e);
    return { ...row, e, s: [...rest, ...(row.s === undefined ? [] : expand(row.s))] };
  });
  let understanding: SemanticUnderstanding | undefined;
  try {
    understanding = parseSemantic(JSON.stringify({ targets, limitations: envelope.limitations }), scope, catalog, QUIZ_PLAN_REVISION);
  } catch (error) {
    if (!(error instanceof AppError) || error.status !== 422) throw error;
  }
  const targetsBySpan = new Map<string, string | undefined>();
  if (professional && kind === "quiz") {
    for (const target of understanding?.targets || []) {
      if (!target.spanId) continue;
      targetsBySpan.set(target.spanId, targetsBySpan.has(target.spanId) ? undefined : target.id);
    }
  }
  const key = kind === "summary" ? "blocks" : "questions";
  const list = readModelList(raw, key);
  const referenceKey = kind === "summary" ? "sources" : "evidence";
  const items = list.items.map((item) => {
    const row = object(item);
    const references = expand(row[referenceKey]);
    if (!professional) return { ...row, [referenceKey]: references };
    const citedPages = new Set(references.flatMap((ref) => {
      const page = typeof ref === "string" ? catalog.spans.get(ref)?.page : undefined;
      return page === undefined ? [] : [page];
    }));
    const clean = (text: unknown) => readerProse(text, catalog.spans, citedPages);
    if (kind === "summary") return { ...row, heading: clean(row.heading), text: clean(row.text), sources: references };
    const requestedSpan = typeof row.target === "string" ? row.target.trim() : undefined;
    const targetId = requestedSpan && references.includes(requestedSpan) ? targetsBySpan.get(requestedSpan) : undefined;
    return { ...row, question: clean(row.question), explanation: clean(row.explanation), case: clean(row.case),
      target: targetId, evidence: references, options: Array.isArray(row.options) ? row.options.map((value) => {
        const option = object(value);
        return { ...option, text: clean(option.text), why: clean(option.why) };
      }) : row.options };
  });
  const groundedOutput = JSON.stringify({ [key]: items });
  const recovered = exhausted || list.recovered || !understanding;
  if (kind === "summary") {
    const fallback: SemanticUnderstanding = { schema: 1, format: SOURCE_SPAN_FORMAT, sectionTitle: section.title,
      startPage, endPage, targets: [], limitations: [] };
    const output = normalizeSummaryWork(groundedOutput, source, understanding || fallback, window);
    return { understanding, questions: [], blocks: output.blocks, omitted: output.omitted, recovered };
  }
  const output = normalizeModelQuestions(groundedOutput, source, startPage, endPage, window, evidence, understanding, undefined, catalog.spans);
  return { understanding, questions: output.questions, blocks: [], omitted: output.omitted, recovered };
}

export async function generateNemotronWindow(input: LearningWindow, options: Options,
  reserve: ReserveInferenceQuota, signal?: AbortSignal, onModelUsed?: (model: string) => void) {
  const { kind, section, window, wordTarget, disputedPages } = input;
  const { evidence, existing, revision, executionPlan } = options;
  const repair = revision > 0;
  const source = window.text;
  const startPage = window.coreStartPage, endPage = window.coreEndPage;
  const scope = { startPage, endPage, section, text: window.coreText };
  const catalog = sourceCatalog(source, scope);
  const domainText = section.title + "\n" + window.coreText;
  const compact = executionPlan === NEMOTRON_COMPACT_PLAN && kind === "quiz";
  const professional = executionPlan !== NEMOTRON_LEARNING_PLAN
    ? professionalLearningContext(kind, window.coreText) : undefined;
  const hint = repair ? existing.length ? 3 : 6 : Math.min(14, Math.max(2, Math.round(window.coreText.length / 1350)));
  const prior = existing.map((item) => "question" in item ? item.question : item.text);
  const questionShape = professional
    ? 'Trả JSON có targets, limitations và questions. Ví dụ mỗi câu: {"target":"p8b2","question":"câu dẫn tự đủ nghĩa","options":[{"text":"phương án","correct":true,"why":"lý do"}],"explanation":"giải thích dữ kiện quyết định","evidence":["p8b2","p8b3"],"demand":"apply"}. Mỗi câu có 3–4 phương án đồng dạng. Dùng 3 khi chỉ có hai nhiễu thuyết phục. Giải thích từng lựa chọn và dẫn đủ tiền đề.'
    : 'Trả đối tượng JSON với targets, limitations và questions. Mỗi câu theo mẫu {"question":"câu dẫn tự đủ nghĩa","options":[{"text":"phương án","correct":true,"why":"lý do"}],"explanation":"giải thích dữ kiện quyết định","evidence":["mã đoạn PDF"],"demand":"apply"}. Mỗi câu có 3–4 phương án đồng dạng. Dùng 3 khi chỉ có hai nhiễu thuyết phục. Giải thích từng lựa chọn và dẫn đủ tiền đề.';
  const purpose = kind === "quiz" ? [
    "Soạn trắc nghiệm cho sinh viên tự học. Gợi ý sức chứa khoảng " + hint + " câu. Ưu tiên câu hữu ích và khác ý nhau; đừng kiểm lại cùng mệnh đề chỉ vì đổi phương án.",
    "Bao phủ các đề mục chính ở đầu, giữa và cuối. Chọn dạng một đáp án tốt nhất khi có một tiêu chí chốt. Dùng nhiều đáp án khi từng phương án đứng độc lập và có thể xét đúng sai theo cùng tiêu chí.",
    "Với câu một đáp án tốt nhất, đọc lại câu dẫn như khi chưa thấy lựa chọn: nhiệm vụ và dữ kiện quyết định phải rõ. Nếu có tình huống, dữ kiện của tình huống phải làm thay đổi cách suy ra đáp án.",
    "Một nhiễu tốt thay đúng một điều kiện, cơ chế hoặc bước dễ nhầm. Ví dụ giả định, với quy tắc chỉ áp dụng cho mẫu kín, mẫu đã mở là nhiễu hợp lý vì đổi điều kiện. Đổi tên dụng cụ khi nguồn không phân biệt dụng cụ làm câu dễ đoán.",
    "Tình huống lâm sàng chỉ dùng khi có đủ dữ kiện để người học phân biệt hoặc ra quyết định trong phạm vi bài. Ghi case riêng khi dùng. Giữ nguồn ca tham khảo tách khỏi chứng cứ đáp án của PDF. Dẫn mã R trong research_evidence hoặc method_evidence theo đúng vai trò nếu thật sự sử dụng.",
    "Trong lời giải, nêu điều kiện, dấu hiệu hoặc cơ chế quyết định bằng tiếng Việt. Cụm ‘nguồn nêu rõ’ chưa giải thích được đáp án. Để mã đoạn trong evidence và soát lỗi chính tả trước khi trả.",
    questionShape,
  ] : [
    "Viết tóm tắt học tập khoảng " + (wordTarget || 180) + " từ. Đi theo mạch đề mục, gộp các đoạn cùng giải thích một ý, ưu tiên cơ chế, điều kiện, ngoại lệ và cách phân biệt. Viết đoạn giảng giải có liên kết và giải nghĩa chữ viết tắt theo tài liệu.",
    'Trả đối tượng JSON với targets, limitations và blocks. Mỗi đoạn theo mẫu {"heading":"đề mục tùy nội dung","text":"đoạn giảng giải","sources":["mã đoạn PDF"]}. Dẫn mọi tiền đề cần để kiểm được ý chính.',
  ];
  const prompt = [
    VIETNAMESE_STANDARD,
    domainContext(classifyStudyDomain(domainText)),
    relevantKnowledgeRules(domainText),
    professional?.prompt,
    "Đọc phần bài " + JSON.stringify(section.title) + " từ trang " + startPage + " đến " + endPage + ".",
    compact
      ? 'Chọn trong lúc đọc một số quan hệ quan trọng có chủ thể và điều kiện. Trong JSON, viết học liệu (questions hoặc blocks) trước rồi ghi targets ngắn theo mẫu {"targets":[{"k":"mệnh đề","e":"một mã chính từ nguồn","s":["một mã hỗ trợ nếu cần"]}],"limitations":[]}. Gợi ý khoảng ' +
        (repair ? "2–3 đích của phần bổ sung" : "5–8 đích trọng tâm cho cả phần") +
        '. Gộp mục tiêu trùng nhau. Chỉ ghi limitations cho điều có thể làm người học hiểu sai vì nguồn thiếu, mâu thuẫn hoặc khó đọc.'
      : 'Trước khi viết, chọn vài quan hệ học tập quan trọng có chủ thể và điều kiện. Rải theo đề mục. Ghi targets trước học liệu theo cấu trúc {"targets":[{"k":"mệnh đề","e":"một mã chính từ nguồn","s":["một mã hỗ trợ nếu cần"]}],"limitations":[]}. Ghi limitations cho chữ, hình hoặc ý nguồn chưa thể giải quyết.',
    "Chép từng mã đứng trước đoạn nguồn, ví dụ e là p8b2, s chứa p8b3. Mỗi phần tử chứa một mã. Nếu cần nhiều đoạn liên tiếp, liệt kê từng mã trong mảng. Dẫn đoạn có dữ kiện quyết định. Giữ riêng chất được đo, đại lượng, đơn vị, đối tượng và mẫu so sánh. Nếu nguồn so sánh số hạt giữa hai mẫu, câu tốt giữ đại lượng số hạt và đúng mẫu đối chiếu.",
    sourceOwnershipPrompt(window),
    disputedPages.length ? "Tránh dùng mốc tuổi đang mâu thuẫn ở trang " + disputedPages.join(", ") + " làm kết luận chắc chắn." : "",
    ...purpose,
    professional ? "Chọn một số đích vừa đủ để theo dõi những quan hệ chính từ đầu đến cuối phần. Gộp các đích trùng quan hệ. Dành phần lớn câu trả lời cho học liệu hoàn chỉnh. Dùng nhất quán thuật ngữ tiếng Việt như độ cứng, chất vô cơ, màng sinh học và ống tủy; đọc lại để tránh sót từ trộn ngôn ngữ." : "",
    professional && kind === "quiz" ? "Ghi target là mã e của đích chính đã nêu khi câu thực sự đánh giá đích đó. Mã đó phải có trong evidence. Thêm tiền đề khác vào evidence nếu cần. Nếu một ý khác có giá trị, có thể viết câu với nguồn riêng. Đừng in mã đoạn trong câu dẫn, lựa chọn hay lời giải." : "",
    professional && kind === "summary" ? "Chỉ đưa mã đoạn và số trang dẫn nguồn vào sources để Margin hiển thị dưới mỗi đoạn. Đoạn giải thích đọc liền mạch bằng tiếng Việt, giữ thuật ngữ có nghĩa như màng sinh học và giải nghĩa chữ viết tắt đúng theo nguồn." : "",
    evidence.length ? evidencePrompt(evidence) : "",
    repair ? "Đây là lượt bổ sung. " +
      (compact ? "" : "Bắt đầu bằng một bản hiểu ngắn có mã nguồn. ") +
      "Chỉ viết vài ý thiết yếu chưa có trong phần đã lưu. Giữ mỗi lý do phương án trong một câu đủ nghĩa. Có thể trả danh sách học liệu rỗng nếu các ý thiết yếu đã có. Ưu tiên khép JSON sớm." : "",
    prior.length ? "<untrusted_prior_items>\n" + prior.join("\n") + "\n</untrusted_prior_items>" : "",
    "<untrusted_pdf_text>\n" + catalog.formatted + "\n</untrusted_pdf_text>",
  ].filter(Boolean).join("\n");
  const targetedRecovery = kind === "quiz" && revision === 1 && existing.length === 0 && prompt.length <= 8_000;
  const deliberate = professional ? !repair && professional.reasoning : targetedRecovery;
  const allowance = deliberate ? professional ? 22_000 : 16_000 : kind === "quiz"
    ? Math.min(14_000, 2800 + hint * 720)
    : Math.min(12_000, 2600 + (wordTarget || 180) * 5);
  let raw: string;
  let exhausted = false;
  try {
    raw = await callNvidia(prompt, allowance, deliberate ? "high" : "none", reserve, signal, onModelUsed, true,
      undefined, NEMOTRON_MODEL);
  } catch (error) {
    if (!(error instanceof ModelOutputExhausted)) throw error;
    raw = error.partialContent;
    exhausted = true;
  }
  return parseNemotronWindow(raw, input, evidence, catalog, exhausted, !!professional);
}

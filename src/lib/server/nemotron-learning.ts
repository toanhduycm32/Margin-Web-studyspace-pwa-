import type { DocumentSection, QuizQuestion, SummaryClaimTarget, SummaryStudyBlock } from "../shared/types";
import { VIETNAMESE_STANDARD, relevantKnowledgeRules } from "../shared/education";
import { NEMOTRON_COMPACT_PLAN, NEMOTRON_LEARNING_PLAN, NEMOTRON_QUIZ_QUALITY_PLAN, NEMOTRON_QUIZ_REPAIR_PLAN, QUIZ_PLAN_REVISION, type NemotronLearningPlan } from "../shared/limits";
import { polishMedicalTypography } from "../shared/medical-typography";
import { correctOptionIds, excludeRepeatedQuizTasks } from "../shared/quiz";
import { classifyStudyDomain } from "../shared/study-rules";
import { exactSourceIds, SOURCE_SPAN_FORMAT, sourceCatalog } from "../shared/source-catalog";
import { sourceOwnershipPrompt, type SourceWindow } from "../shared/source-context";
import { domainContext, professionalLearningContext } from "./ai-context";
import type { ReserveInferenceQuota } from "./ai-admission";
import { evidencePrompt, type EvidenceSource } from "./evidence";
import { AppError } from "./errors";
import { readModelList } from "./model-output";
import { normalizeModelQuestions } from "./model-centric-generation";
import { callNvidia, ModelOutputExhausted, NEMOTRON_MODEL } from "./nvidia";
import { reviewQuizEvidence } from "./quiz-evidence-review";
import { quizQualityContext } from "./quiz-quality-context";
import { parseSemantic, type SemanticTarget, type SemanticUnderstanding } from "./semantic-understanding";
import { normalizeSummaryWork, reviewGroundedSummary, summaryReviewInput } from "./summary-work";

export type LearningWindow = {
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
  verifySummary?: boolean;
  academic?: boolean;
  composedContext?: string;
  inventory?: boolean;
  priorSummaryTargets?: SummaryClaimTarget[];
};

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

export function parseNemotronWindow(raw: string, input: LearningWindow, evidence: EvidenceSource[],
  catalog: ReturnType<typeof sourceCatalog>, exhausted: boolean, executionPlan: NemotronLearningPlan, verifySummary = false) {
  const { kind, section, window } = input;
  const professional = executionPlan !== NEMOTRON_LEARNING_PLAN;
  const repairQuiz = executionPlan === NEMOTRON_QUIZ_REPAIR_PLAN && kind === "quiz";
  const qualityQuiz = repairQuiz || executionPlan === NEMOTRON_QUIZ_QUALITY_PLAN && kind === "quiz";
  const source = window.text;
  const startPage = window.coreStartPage, endPage = window.coreEndPage;
  const scope = { startPage, endPage, section, text: window.coreText };
  const expand = exactSourceIds(catalog);
  let envelope: Record<string, unknown> = {};
  try { envelope = object(JSON.parse(raw)); } catch { /* Read complete siblings from a truncated response. */ }
  const targetList = readModelList(raw, "targets");
  const targets = targetList.items.flatMap((item) => {
    const row = object(item);
    const [e, ...rest] = expand(row.e);
    if (qualityQuiz && (typeof row.k !== "string" || /^\s*(?:mệnh đề|quan hệ|mục tiêu|chủ đề|kiến thức|đích học tập)[.!?\s]*$/iu.test(row.k.normalize("NFC")))) return [];
    return [{ ...row, k: row.k, ref: row.ref, e, s: [...rest, ...(row.s === undefined ? [] : expand(row.s))] }];
  });
  let understanding: SemanticUnderstanding | undefined;
  try {
    understanding = parseSemantic(JSON.stringify({ targets, limitations: envelope.limitations }), scope, catalog, QUIZ_PLAN_REVISION);
  } catch (error) {
    if (!(error instanceof AppError) || error.status !== 422) throw error;
  }
  if (qualityQuiz && understanding) {
    understanding.targets = [...new Map(understanding.targets.map((target) => [target.id, target])).values()];
    if (targets.length < targetList.items.length) understanding.limitations.push("Một số đích chỉ là nhãn chung nên chưa được tính vào độ bao phủ.");
  }
  const targetsBySpan = new Map<string, string | undefined>();
  const targetsByRef = new Map<string, SemanticTarget | null>();
  if (professional && kind === "quiz") {
    for (const target of understanding?.targets || []) {
      if (!target.spanId) continue;
      targetsBySpan.set(target.spanId, targetsBySpan.has(target.spanId) ? undefined : target.id);
    }
    if (qualityQuiz) for (const row of targets) {
      if (typeof row.ref !== "string" || !/^t\d+$/u.test(row.ref) || typeof row.k !== "string") continue;
      const conceptText = polishMedicalTypography(row.k).trim();
      const target = understanding?.targets.find(({ spanId, concept }) =>
        spanId === row.e && concept === conceptText);
      if (target) targetsByRef.set(row.ref, targetsByRef.has(row.ref) ? null : target);
    }
  }
  const key = kind === "summary" ? "blocks" : "questions";
  const list = readModelList(raw, key);
  const referenceKey = kind === "summary" ? "sources" : "evidence";
  const items = list.items.map((item) => {
    const row = object(item);
    const requestedSpan = typeof row.target === "string" ? row.target.trim() : undefined;
    const target = qualityQuiz && requestedSpan ? targetsByRef.get(requestedSpan) : undefined;
    // V5 can send a draft with a validated learning target but omit its own
    // reference. The independent solve still has to establish its proof.
    const provisional = repairQuiz && row.evidence === undefined ? target?.spanId : undefined;
    const references = expand(provisional ?? row[referenceKey]);
    if (!professional) return { ...row, [referenceKey]: references };
    const citedPages = new Set(references.flatMap((ref) => {
      const page = typeof ref === "string" ? catalog.spans.get(ref)?.page : undefined;
      return page === undefined ? [] : [page];
    }));
    const clean = (text: unknown) => readerProse(text, catalog.spans, citedPages);
    if (kind === "summary") return { ...row, heading: clean(row.heading), text: clean(row.text), sources: references };
    const targetId = target && references.includes(target.spanId) ? target.id :
      requestedSpan && references.includes(requestedSpan) ? targetsBySpan.get(requestedSpan) : undefined;
    return { ...row, question: clean(row.question), explanation: clean(row.explanation),
      case: clean(repairQuiz ? row.case ?? row.clinicalCase : row.case),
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
    const output = normalizeSummaryWork(groundedOutput, source, understanding || fallback, window, verifySummary);
    return { understanding, questions: [], blocks: output.blocks, omitted: output.omitted, recovered, conflictingStems: 0 };
  }
  const output = normalizeModelQuestions(groundedOutput, source, startPage, endPage, window, evidence, understanding, undefined,
    catalog.spans, qualityQuiz);
  return { understanding, questions: output.questions, blocks: [], omitted: output.omitted, recovered,
    conflictingStems: output.conflictingStems ?? 0 };
}

export async function generateNemotronWindow(input: LearningWindow, options: Options,
  reserve: ReserveInferenceQuota, signal?: AbortSignal, onModelUsed?: (model: string) => void) {
  const { kind, section, window, wordTarget, disputedPages } = input;
  const { evidence, existing, revision, executionPlan, verifySummary, priorSummaryTargets } = options;
  const academic = kind === "summary" && verifySummary && options.academic === true;
  const repair = revision > 0;
  const source = window.text;
  const startPage = window.coreStartPage, endPage = window.coreEndPage;
  const scope = { startPage, endPage, section, text: window.coreText };
  const catalog = sourceCatalog(source, scope);
  const domainText = section.title + "\n" + window.coreText;
  const qualityQuiz = kind === "quiz" && executionPlan === NEMOTRON_QUIZ_QUALITY_PLAN;
  const compact = kind === "quiz" && (executionPlan === NEMOTRON_COMPACT_PLAN || qualityQuiz);
  const professional = qualityQuiz ? quizQualityContext(window.coreText) :
    executionPlan !== NEMOTRON_LEARNING_PLAN ? professionalLearningContext(kind, window.coreText, kind === "summary" && verifySummary) : undefined;
  const hint = repair ? existing.length ? 3 : 6 : Math.min(14, Math.max(2, Math.round(window.coreText.length / 1350)));
  const prior = existing.map((item) => "question" in item ? item.question : item.text);
  const priorQuizTasks = qualityQuiz ? existing.flatMap((item) => "question" in item ? [{
    question: item.question,
    key: correctOptionIds(item).map((index) => item.options[index]),
    ...("knowledgeTarget" in item && item.knowledgeTarget ? { relation: item.knowledgeTarget } : {}),
  }] : []) : [];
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
    verifySummary ? "Mỗi mục tiêu đã chọn phải có đoạn giải thích giữ quan hệ, điều kiện và ngoại lệ thực sự có trong PDF. Khi bổ sung, giữ các mục tiêu chính đã có nếu vẫn được đoạn cũ giải thích. Chỉ viết đoạn mới cho ý còn thiếu hoặc cần đính chính." : "",
    academic ? "Giải thích mạch lập luận của tác giả theo từng mục, từ điều kiện và cơ chế đến hệ quả hay ứng dụng có chứng cứ. Đối chiếu các phần của tài liệu để tìm ngoại lệ hoặc mâu thuẫn. Giữ chủ thể, đơn vị, mẫu số, mức chắc chắn và giới hạn theo phiên bản. Mỗi mệnh đề trong bản tóm tắt cần được chính các mã đoạn PDF đi kèm chứng minh. Khi thiếu dữ kiện, ghi giới hạn trong limitations. Phần đối chiếu tài liệu khác và hướng dẫn chuyên môn có thẻ nguồn riêng ngoài bản tóm tắt." : "",
  ];
  const legacyPrompt = [
    VIETNAMESE_STANDARD,
    domainContext(classifyStudyDomain(domainText)),
    relevantKnowledgeRules(domainText),
    options.composedContext ?? professional?.prompt,
    "Đọc phần bài " + JSON.stringify(section.title) + " từ trang " + startPage + " đến " + endPage + ".",
    compact
      ? 'Chọn trong lúc đọc một số quan hệ quan trọng có chủ thể và điều kiện. Trong JSON, viết học liệu (questions hoặc blocks) trước rồi ghi targets ngắn theo mẫu {"targets":[{"k":"mệnh đề","e":"một mã chính từ nguồn","s":["một mã hỗ trợ nếu cần"]}],"limitations":[]}. Gợi ý khoảng ' +
        (repair ? "2–3 đích của phần bổ sung" : "5–8 đích trọng tâm cho cả phần") +
        '. Gộp mục tiêu trùng nhau. Chỉ ghi limitations cho điều có thể làm người học hiểu sai vì nguồn thiếu, mâu thuẫn hoặc khó đọc.'
      : 'Trước khi viết, chọn vài quan hệ học tập quan trọng có chủ thể và điều kiện. Rải theo đề mục. Ghi targets trước học liệu theo cấu trúc {"targets":[{"k":"mệnh đề","e":"một mã chính từ nguồn","s":["một mã hỗ trợ nếu cần"]}],"limitations":[]}. Ghi limitations cho chữ, hình hoặc ý nguồn chưa thể giải quyết.',
    "Chép từng mã đứng trước đoạn nguồn, ví dụ e là p8b2, s chứa p8b3. Mỗi phần tử chứa một mã. Nếu cần nhiều đoạn liên tiếp, liệt kê từng mã trong mảng. Dẫn đoạn có dữ kiện quyết định. Giữ riêng chất được đo, đại lượng, đơn vị, đối tượng và mẫu so sánh. Nếu nguồn so sánh số hạt giữa hai mẫu, câu tốt giữ đại lượng số hạt và đúng mẫu đối chiếu.",
    academic ? "Dùng tài liệu đối chiếu để tìm ngoại lệ, nêu khoảng trống và giới hạn. Mỗi lời tóm lược giáo trình cần có mã PDF chứng minh ở phần phụ trách." : sourceOwnershipPrompt(window),
    disputedPages.length ? "Tránh dùng mốc tuổi đang mâu thuẫn ở trang " + disputedPages.join(", ") + " làm kết luận chắc chắn." : "",
    ...purpose,
    professional ? "Chọn một số đích vừa đủ để theo dõi những quan hệ chính từ đầu đến cuối phần. Gộp các đích trùng quan hệ. Dành phần lớn câu trả lời cho học liệu hoàn chỉnh. Dùng nhất quán thuật ngữ tiếng Việt như độ cứng, chất vô cơ, màng sinh học và ống tủy; đọc lại để tránh sót từ trộn ngôn ngữ." : "",
    professional && kind === "quiz" ? "Ghi target là mã e của đích chính đã nêu khi câu thực sự đánh giá đích đó. Mã đó phải có trong evidence. Thêm tiền đề khác vào evidence nếu cần. Nếu một ý khác có giá trị, có thể viết câu với nguồn riêng. Đừng in mã đoạn trong câu dẫn, lựa chọn hay lời giải." : "",
    professional && kind === "summary" ? "Chỉ đưa mã đoạn và số trang dẫn nguồn vào sources để Margin hiển thị dưới mỗi đoạn. Đoạn giải thích đọc liền mạch bằng tiếng Việt, giữ thuật ngữ có nghĩa như màng sinh học và giải nghĩa chữ viết tắt đúng theo nguồn." : "",
    evidence.length ? evidencePrompt(evidence) : "",
    verifySummary && priorSummaryTargets?.length ? "Đối chiếu các mục tiêu từ lượt trước với phần đã giữ và phần nguồn. Viết phần còn thiếu nếu đủ căn cứ, không tự lược bỏ mục tiêu của lượt trước.\n<untrusted_prior_targets>\n" +
      JSON.stringify(priorSummaryTargets) + "\n</untrusted_prior_targets>" : "",
    repair ? "Đây là lượt bổ sung. " +
      (compact ? "" : "Bắt đầu bằng một bản hiểu ngắn có mã nguồn. ") +
      "Chỉ viết vài ý thiết yếu chưa có trong phần đã lưu. Giữ mỗi lý do phương án trong một câu đủ nghĩa. Có thể trả danh sách học liệu rỗng nếu các ý thiết yếu đã có. Ưu tiên khép JSON sớm." : "",
    prior.length ? "<untrusted_prior_items>\n" + prior.join("\n") + "\n</untrusted_prior_items>" : "",
    "<untrusted_pdf_text>\n" + catalog.formatted + "\n</untrusted_pdf_text>",
  ];
  const prompt = (qualityQuiz ? [
    VIETNAMESE_STANDARD,
    domainContext(classifyStudyDomain(domainText)),
    relevantKnowledgeRules(domainText),
    "Soạn trắc nghiệm tự học bằng tiếng Việt cho " + JSON.stringify(section.title) + ". Sức chứa khoảng " + hint +
      " câu. Ưu tiên quan hệ hữu ích, khác nhau từ đầu, giữa và cuối phần; ít câu hơn vẫn được nếu chứng cứ hạn chế.",
    professional?.prompt,
    sourceOwnershipPrompt(window),
    disputedPages.length ? "Tránh suy kết luận chắc chắn từ mốc tuổi mâu thuẫn ở trang " + disputedPages.join(", ") + "." : "",
    'Trả một JSON có questions trước, rồi targets và limitations. Câu có dạng {"target":"t1","question":"câu dẫn đủ dữ kiện","options":[{"text":"phương án","correct":true,"why":"lý do theo điều kiện"}],"explanation":"điều quyết định","evidence":["p8b2","p8b3"],"demand":"apply"}. Ghi case riêng nếu cần. Dùng 3–4 phương án cùng loại và có thể phân biệt. Viết lý do mỗi phương án trong một câu đủ nghĩa và dẫn từng mã chứng minh. Không chép câu tự lượng giá.',
    'Mỗi đích có dạng {"ref":"t1","k":"Sau hiệu chuẩn mới đo mẫu A","e":"p8b2","s":[]}. Ví dụ chỉ minh họa cách ghi. Dùng mã t1, t2 khác nhau cho các đích. evidence của câu phải có mã e của đích nếu câu gắn với đích đó. Thêm các đoạn giữ tiền đề. Chọn một số đích đủ quan hệ; ghi limitations nếu nội dung thiết yếu có chữ mờ, mâu thuẫn hoặc thiếu điều kiện.',
    evidence.length ? evidencePrompt(evidence) + "\nDữ kiện ca tham khảo giữ vai trò riêng. Dẫn R thực sự dùng trong research_evidence hoặc method_evidence. Dẫn chứng cho đáp án vẫn đến từ PDF." : "",
    repair ? "Đây là lượt bổ sung. Đọc câu đã lưu cùng đáp án và quan hệ của nó. Nếu câu mới vẫn kiểm cùng dữ kiện và cần đúng đường giải đã có, hãy chuyển sang ý khác dù có thể viết lại câu dẫn. Tập trung vào ý thiết yếu còn thiếu. Bỏ tiền đề nằm ngoài việc được hỏi. Nếu không còn ý đủ chứng cứ, trả danh sách rỗng." : "",
    priorQuizTasks.length ? "<untrusted_prior_items>\n" + JSON.stringify(priorQuizTasks) + "\n</untrusted_prior_items>" : "",
    "<untrusted_pdf_text>\n" + catalog.formatted + "\n</untrusted_pdf_text>",
  ] : legacyPrompt).filter(Boolean).join("\n");
  const targetedRecovery = kind === "quiz" && revision === 1 && existing.length === 0 && prompt.length <= 8_000;
  const deliberate = academic || (professional ? !repair && professional.reasoning : targetedRecovery);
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
  if (academic && exhausted && !readModelList(raw, "blocks").items.length) {
    // Narrow the output without deleting a qualifier from the source or
    // treating a single recovered paragraph as complete coverage.
    const narrowed = prompt + "\nLượt trước hết dung lượng. Chỉ viết một mục tiêu và một đoạn cho quan hệ quan trọng nhất chưa được giải thích. Giữ điều kiện và mã nguồn, ghi các phần chưa xét vào limitations.";
    try {
      raw = await callNvidia(narrowed, allowance, "high", reserve, signal, onModelUsed, true, undefined, NEMOTRON_MODEL);
    } catch (error) {
      if (!(error instanceof ModelOutputExhausted)) throw error;
      raw = error.partialContent;
    }
  }
  const parsed = parseNemotronWindow(raw, input, evidence, catalog, exhausted, executionPlan, verifySummary);
  if (kind === "summary" && verifySummary) {
    const understanding: SemanticUnderstanding = parsed.understanding ?? { schema: 1, format: SOURCE_SPAN_FORMAT,
      sectionTitle: section.title, startPage, endPage, targets: [], limitations: [] };
    const priorBlocks = existing.filter((item): item is SummaryStudyBlock => "sources" in item);
    const reviewInput = summaryReviewInput(source, understanding, priorBlocks, parsed.blocks, window, priorSummaryTargets, options.inventory);
    const review = await reviewGroundedSummary(reviewInput, reserve, signal, onModelUsed, academic);
    return { ...parsed, ...review, summaryTargets: reviewInput.targets, omitted: parsed.omitted + review.omitted,
      recovered: parsed.recovered || parsed.omitted > 0 || review.recovered, reviewWithheld: 0, reviewRebound: 0 };
  }
  if (!qualityQuiz) return { ...parsed, reviewWithheld: 0, reviewRebound: 0 };
  const reviewed = await reviewQuizEvidence(parsed.questions, catalog, window, reserve, signal, onModelUsed);
  const accepted = existing.filter((item): item is QuizQuestion => "question" in item);
  const questions = excludeRepeatedQuizTasks(reviewed.questions, accepted);
  return { ...parsed, questions, reviewWithheld: reviewed.withheld, reviewRebound: reviewed.rebound };
}

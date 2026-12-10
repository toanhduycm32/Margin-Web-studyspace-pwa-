import { indexDocumentSource, normalizeSourceQuote } from "../shared/document-source";
import type { SourceSpan } from "../shared/source-catalog";
import type { QuizAssessmentOpportunity } from "../shared/types";

const common = {
  id: "grounded-assessment-v1",
  author: [
    "Đọc từng đề mục để nêu các quan hệ có thể kiểm tra: đối tượng, quan hệ, điều kiện và dữ kiện quyết định. Chọn hành động học tập cụ thể như nhận diện, so sánh, giải thích cơ chế hoặc phân biệt trong ca. Hai câu dẫn tới cùng lời giải dựa trên cùng tiền đề chỉ tính một.",
    "Chọn nhiều khi PDF nêu ít nhất hai đặc tính độc lập dưới cùng điều kiện. Ví dụ nguồn giả định nói nhóm K có hai chức năng độc lập A và B, còn C thuộc nhóm L. Hỏi chọn tất cả chức năng của K, đánh dấu A và B, loại C vì thuộc L. Nếu việc xác nhận một phương án đã buộc một phương án khác đúng, gộp thông tin hoặc đổi phương án thứ hai sang một quyết định riêng có nguồn. Cấu trúc có nhánh tạo hệ thống và cấu trúc không phải ống đơn là cùng một quyết định; nhánh phụ và hạt canxi là hai đặc điểm khác nhau. Một quyết định phân biệt giữa hai nhóm dùng một đáp án tốt nhất.",
    "Nhận diện quan hệ quan trọng dùng remember. So sánh hay giải thích một cơ chế dùng understand hoặc apply theo dữ kiện. Tính đến các giả thuyết gần nhau, kết hợp các tiền đề, hoặc xác định dữ kiện thiếu mới dùng analyze. Thay đổi tên người trong ví dụ không làm câu khó hơn.",
    "Dẫn một đoạn cho mỗi tiền đề quan trọng. Đáp án nhiễu phải sai ngay dưới điều kiện đã nêu. Mọi lựa chọn cùng loại, cùng câu hỏi và có lý do phân biệt. Tiếng Việt tự nhiên, nhất quán với thuật ngữ PDF. Giữ chữ viết tắt, ký hiệu và đơn vị có nghĩa. Tránh lặp ý, thiếu dấu, đáp án dài nổi bật và câu có sẵn đáp án trong đề.",
    "Đọc câu dẫn như một câu độc lập. Ghi bệnh, nhóm đối tượng hoặc phép đo khi đó là điều kiện để xác định khóa. Tên mục có thể làm rõ câu dẫn, nhưng không được xem là phần học viên phải tự đoán. Giữ đúng đại lượng của nguồn, ví dụ không đổi tốc độ khoan thành kích thước lỗ hàn.",
  ].join("\n"),
  review: "Kiểm đủ điều kiện, dấu hiệu phân biệt và toàn bộ đáp án. Nếu câu dẫn để người học đoán bệnh cảnh hoặc đổi đại lượng của nguồn, yêu cầu sửa đúng trường đó. Lời giải giải thích nội dung học bằng dữ kiện quyết định, không nhắc lại cách ra đề. Nguồn im lặng về một lựa chọn không đủ để chứng minh lựa chọn sai. Giữ quan hệ so sánh và phạm vi được tác giả giáo trình nêu.",
};

const endodonticAnatomy = {
  id: "pulp-structure-function-v1",
  author: "Trong giải phẫu tủy, nối buồng kín và đường mạch hẹp với hậu quả mà PDF nêu. Tách lớp mô, tế bào, chức năng tạo ngà, dinh dưỡng, dẫn truyền và bảo vệ. Khi so sánh Aδ và C, giữ riêng myelin, phân bố, ngưỡng và loại cảm giác. Ví dụ câu tốt so sánh hai sợi dưới cùng thuộc tính. Câu sai suy loại sợi chỉ từ mô tả đau của người bệnh. Nếu câu bắc qua ranh giới trang, dẫn cả hai đoạn. Chú thích ảnh chỉ hỗ trợ các nhãn được ghi bằng chữ.",
  review: "Đối chiếu từng đặc tính Aδ/C với đúng sợi. Không đổi vị trí, ngưỡng, loại cảm giác hoặc chức năng tủy. Khi ghép chức năng–hoạt động, đọc tên nhóm và cả các dòng bên dưới. Trong phần chức năng của tủy, tên ‘Chức năng TK’ dùng TK cho thần kinh. Phân biệt tên này với một hoạt động riêng. Cảnh giác danh sách nhãn ảnh bị biến thành thứ tự hình học.",
};

const endodonticClinical = {
  id: "pulp-clinical-discrimination-v1",
  author: "Vận dụng nội nha theo chuỗi: bệnh sử và thời gian đau sau bỏ kích thích → đáp ứng cảm giác tủy → dấu hiệu khi khám quanh chóp và phim → khả năng phân biệt hoặc dữ kiện còn thiếu. Giữ sự khác nhau giữa đánh giá cảm giác và tưới máu, trạng thái tủy và mô quanh chóp. Với ca giả định, chỉ đưa các phát hiện làm thay đổi suy luận. Ví dụ câu tốt hỏi khả năng phù hợp nhất khi PDF hỗ trợ cụm dữ kiện, hoặc hỏi cần thêm thông tin khi hai khả năng còn cùng hợp lý. Một dấu hiệu dương hay âm đơn độc không xác nhận mô bệnh học. Chỉ định cũ chỉ hỏi theo phạm vi giáo trình, tránh suy thành hướng dẫn áp dụng chung.",
  review: "Phân riêng đau tự phát, kéo dài sau bỏ kích thích, thử lạnh/điện, gõ và hình ảnh. Kết quả thử cảm giác không trực tiếp đo tưới máu. Các chỉ định trong nguồn chỉ có giá trị trong điều kiện giáo trình được hỏi. Một phim hay một triệu chứng không đủ xác nhận bệnh.",
};

const endodonticDiagnosticScope = {
  id: "pulp-diagnostic-scope-v1",
  author: [
    "Chọn một phép suy luận trước khi viết ca. Khi hỏi chẩn đoán tủy, dùng các lựa chọn đều là chẩn đoán tủy. Khi hỏi về cả tủy và quanh chóp, viết mọi lựa chọn dưới dạng nhận định về hai trục vì hai tình trạng có thể cùng tồn tại. Thử lạnh và thử điện khảo sát cảm giác tủy. Gõ tạo kích thích cơ học để đánh giá đáp ứng đau. Phim mô tả thay đổi cấu trúc.",
    "Nếu nguồn mô tả một tình trạng tủy và chỉ liệt kê tên tình trạng quanh chóp, hỏi nhận định nào được các phát hiện hiện có hỗ trợ. Trong case, ghi bệnh sử và kết quả quan sát. Để nhận định ‘chưa đủ căn cứ xác định tình trạng quanh chóp’ ở phần lựa chọn và lời giải để người học phải tự suy ra. Ví dụ giả định: kiểu đau gợi A và phim cho thấy dây chằng thay đổi. Lựa chọn đúng có thể nêu kiểu đau gợi A, phim cho thấy một thay đổi và phân loại quanh chóp cần thêm căn cứ. Viết mọi lựa chọn bằng hai vế ngắn, cùng thứ tự tủy rồi quanh chóp. Với nhiễu ghép hai ý, lý do chỉ rõ vế cần thêm căn cứ. Kết quả thử tủy âm tính cũng giữ ở mức gợi ý khi giải thích cả đáp án đúng lẫn đáp án nhiễu. Dùng mô tả có thật trong PDF. Hỏi tên xét nghiệm hoặc một chẩn đoán quanh chóp cụ thể khi thân bài đưa đủ tiêu chí.",
    "Giữ mức chắc chắn của từng dấu hiệu trong câu dẫn, phương án và lý do. Ví dụ khi nguồn ghi có thể đáp ứng nóng, câu tốt hỏi mô tả nào giữ đúng chữ ‘có thể’, với hai nhiễu ‘luôn đáp ứng’ và ‘luôn không đáp ứng’. Như vậy cả hai nhiễu sai vì đổi mức chắc chắn, và người không đáp ứng nóng vẫn nằm trong phạm vi nguồn. Với phim chưa thấy thay đổi, đáp án giới hạn ở phát hiện trên phim và nhu cầu đối chiếu thêm dữ kiện.",
    "Phát hiện và bước khám là hai loại đáp án. Ví dụ hỏi cần tìm gì khi chưa thấy lỗ sâu thì tất cả phương án đều là bước khám dưới điều kiện đó. Hỏi đã quan sát thấy gì thì tất cả là kết quả. Mỗi lời giải thích nhiễu nêu chi tiết nào của tình huống hoặc nguồn khiến nó sai. Dùng dữ kiện phân biệt có trong bài khi viết về tiền sử điều trị tủy, thay vì tự thêm một quy luật cho mọi răng đã điều trị.",
  ].join("\n"),
  review: [
    "Kiểm riêng trục tủy, mô cứng và quanh chóp, kể cả khi một câu giải được nhiều trục. Gõ đánh giá đáp ứng đau khi tác động cơ học. Thử lạnh và điện đánh giá cảm giác. ‘Ngưỡng kích thích điện thấp’ và ‘ngưỡng thử điện thấp hơn bình thường’ cùng hướng. ‘Lạnh dương tính’ và ‘lạnh rất đau’ có thể cùng đúng, câu hỏi về mức độ cần chỉ rõ đối chiếu cường độ.",
    "Tìm một tình huống phù hợp với PDF khiến lý do loại nhiễu sai, kể cả khi khóa đúng là lựa chọn tốt nhất. Dấu hiệu viết ‘có thể’ cho phép cả có và vắng. Danh sách chẩn đoán phân biệt chỉ bảo đảm các khả năng cần xem xét. Chỉ gán kết quả gõ, lạnh hay phim cho ca nếu ca cung cấp kết quả đó. Kiểm riêng từ chỉ mức chắc chắn như ‘đòi hỏi’, ‘xác định’, ‘loại trừ’. Mô tả kiểu đau điển hình hỗ trợ diễn giải dưới dữ kiện ca. Thử tủy âm tính hỗ trợ nghi hoại tử nhưng tự nó chưa xác định mô học hay loại trừ tủy còn sống. Khi một phương án ghép hai mệnh đề, bác phần thật sự vượt nguồn. Ví dụ nếu nhiễu suy ra một loại bệnh chóp từ phim giãn dây chằng, lý do tập trung vào phần suy ra đó. Giữ mức chắc chắn trong từng lý do và lời giải chính.",
  ].join("\n"),
};

function nextCitedBlock(span: SourceSpan, cited: SourceSpan[]) {
  const block = span.blockId.match(/^(p\d+b)(\d+)$/u);
  if (!block || span.id !== span.blockId) return;
  const next = block[1] + (Number(block[2]) + 1);
  return cited.find((candidate) => candidate.page === span.page && candidate.id === next && candidate.blockId === next);
}

function painHistoryCase(primary: SourceSpan | undefined, cited: SourceSpan[]) {
  if (!primary || !/^[-•–]?\s*đau tự nhiên thành cơn/iu.test(primary.text)) return;
  const complete = (span: SourceSpan) => {
    const next = /[.!?:;。]\s*$/u.test(span.text) ? undefined : nextCitedBlock(span, cited);
    const parts = next && /^\p{Ll}/u.test(next.text) ? [span, next] : [span];
    return { text: normalizeSourceQuote(parts.map(({ text }) => text).join(" ")).replace(/^[-•–]\s*/u, ""),
      evidence: parts.map(({ id }) => id) };
  };
  const history = complete(primary);
  if (!/kéo dài[^.]+khoảng cách giữa các cơn đau ngắn/iu.test(history.text)) return;
  const image = cited.find(({ text, page }) => page === primary.page && /^[-•–]?\s*x-quang\s*:/iu.test(text));
  if (!image) return;
  const film = complete(image);
  const apical = film.text.match(/(?:^|[.!?]\s+)(vùng chóp[^.!?]+dây chằng[^.!?]+)\.?$/iu)?.[1];
  if (!apical || /gợi ý|chẩn đoán|áp xe|viêm quanh chóp|hoại tử/iu.test(apical)) return;
  const symptoms = history.text.charAt(0).toLocaleLowerCase("vi") + history.text.slice(1).replace(/\.$/u, "");
  const finding = apical.charAt(0).toLocaleLowerCase("vi") + apical.slice(1);
  const intensity = cited.find(({ page, text }) => page === primary.page && /^[-•–]?\s*cường độ:\s*dữ dội/iu.test(text));
  const night = cited.find(({ page, text }) => page === primary.page && /^[-•–]?\s*đau nhiều về đêm\.?$/iu.test(text));
  const additional = [intensity && `Cơn đau ${normalizeSourceQuote(intensity.text).replace(/^[-•–]?\s*cường độ:\s*/iu, "").replace(/\.$/u, "")}.`,
    night && "Đau nhiều về đêm."].filter(Boolean).join(" ");
  return { kind: "pain_history" as const,
    text: [`Người bệnh ${symptoms}.`, additional, `X-quang: ${finding}.`].filter(Boolean).join(" "),
    evidence: [...history.evidence, ...[intensity?.id, night?.id].filter((id): id is string => !!id), ...film.evidence] };
}

export const PULP_FINDINGS_QUESTION = "Nhận định nào phù hợp nhất với các phát hiện về tủy và mô quanh chóp?";

export function sourcePulpCase(task: QuizAssessmentOpportunity, spans: ReadonlyMap<string, SourceSpan>) {
  if (task.category !== "clinical" || task.demand !== "analyze" ||
      !/(?:quanh chóp|vùng chóp)/iu.test(task.k + " " + task.q)) return;
  const cited = [task.e, ...task.s].flatMap((id) => {
    const span = spans.get(id);
    return span ? [span] : [];
  });
  for (const test of cited) {
    const result = test.text.match(/^[-•–]?\s*thử(?: nghiệm)? t[ủu][yỷ]\s*:\s*(?:\(\s*([−–+-])\s*\)|(âm tính|dương tính))\.?$/iu);
    if (!result) continue;
    const image = nextCitedBlock(test, cited);
    const finding = image?.text.match(/^[-•–]?\s*(x-quang\s*:\s*[^.?!\n]{1,160})\.?$/iu)?.[1];
    if (!image || !finding || /gợi ý|chẩn đoán|áp xe|viêm quanh chóp|hoại tử/iu.test(finding)) continue;
    const response = result[2]?.toLowerCase() ?? (result[1] === "+" ? "dương tính" : "âm tính");
    return { kind: "pulp_test" as const, text: `Thử tủy ${response}. X${finding.slice(1)}.`, evidence: [test.id, image.id] };
  }
  return painHistoryCase(spans.get(task.e), cited);
}

export function quizAssessmentSkills(coreText: string, coverage = false) {
  const source = indexDocumentSource(coreText).flatMap(({ blocks }) =>
    blocks.filter(({ kind }) => kind === "prose" || kind === "list").map(({ text }) => text)).join("\n");
  const pulp = /tủy|tuỷ|endodont|quanh chóp/iu.test(source);
  const anatomy = pulp && /myelin|a\s*[-–]?\s*δ|chức năng|mạch máu|mô học/iu.test(source);
  const clinical = pulp && /viêm\s*t[ủu]y|viêm\s*tuỷ|tủy hoại tử|tuỷ hoại tử|chẩn đoán phân biệt/iu.test(source) &&
    /đau (?:tự phát|tự nhiên|kéo dài|buốt)|bệnh sử|không (?:có phàn nàn|đáp ứng)/iu.test(source) &&
    /thử (?:lạnh|điện|nghiệm)|x-quang|gõ ngang|gõ dọc|thực thể/iu.test(source);
  const selected = [common, ...(anatomy ? [endodonticAnatomy] : []), ...(clinical ? [endodonticClinical] : []),
    ...(coverage && clinical ? [endodonticDiagnosticScope] : [])];
  return { ids: selected.map(({ id }) => id), clinical, author: selected.map(({ author }) => author).join("\n"),
    review: selected.map(({ review }) => review).join("\n") };
}

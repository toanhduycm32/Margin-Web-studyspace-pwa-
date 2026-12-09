import { indexDocumentSource } from "../shared/document-source";

const common = {
  id: "grounded-assessment-v1",
  author: [
    "Đọc từng đề mục để nêu các quan hệ có thể kiểm tra: đối tượng, quan hệ, điều kiện và dữ kiện quyết định. Chọn hành động học tập cụ thể như nhận diện, so sánh, giải thích cơ chế hoặc phân biệt trong ca. Hai câu dẫn tới cùng lời giải dựa trên cùng tiền đề chỉ tính một.",
    "Chọn nhiều khi PDF nêu ít nhất hai đặc tính độc lập dưới cùng điều kiện. Ví dụ nguồn giả định nói nhóm K có hai chức năng độc lập A và B, còn C thuộc nhóm L. Hỏi chọn tất cả chức năng của K, đánh dấu A và B, loại C vì thuộc L. Một quyết định phân biệt giữa hai nhóm dùng một đáp án tốt nhất.",
    "Nhận diện quan hệ quan trọng dùng remember. So sánh hay giải thích một cơ chế dùng understand hoặc apply theo dữ kiện. Tính đến các giả thuyết gần nhau, kết hợp các tiền đề, hoặc xác định dữ kiện thiếu mới dùng analyze. Thay đổi tên người trong ví dụ không làm câu khó hơn.",
    "Dẫn một đoạn cho mỗi tiền đề quan trọng. Đáp án nhiễu phải sai ngay dưới điều kiện đã nêu. Mọi lựa chọn cùng loại, cùng câu hỏi và có lý do phân biệt. Tiếng Việt tự nhiên, nhất quán với thuật ngữ PDF. Giữ chữ viết tắt, ký hiệu và đơn vị có nghĩa. Tránh lặp ý, thiếu dấu, đáp án dài nổi bật và câu có sẵn đáp án trong đề.",
  ].join("\n"),
  review: "Kiểm đủ điều kiện, dấu hiệu phân biệt và toàn bộ đáp án. Nguồn im lặng về một lựa chọn không đủ để chứng minh lựa chọn sai. Giữ quan hệ so sánh và phạm vi được tác giả giáo trình nêu.",
};

const endodonticAnatomy = {
  id: "pulp-structure-function-v1",
  author: "Trong giải phẫu tủy, nối buồng kín và đường mạch hẹp với hậu quả mà PDF nêu. Tách lớp mô, tế bào, chức năng tạo ngà, dinh dưỡng, dẫn truyền và bảo vệ. Khi so sánh Aδ và C, giữ riêng myelin, phân bố, ngưỡng và loại cảm giác. Ví dụ câu tốt so sánh hai sợi dưới cùng thuộc tính. Câu sai suy loại sợi chỉ từ mô tả đau của người bệnh. Nếu câu bắc qua ranh giới trang, dẫn cả hai đoạn. Chú thích ảnh chỉ hỗ trợ các nhãn được ghi bằng chữ.",
  review: "Đối chiếu từng đặc tính Aδ/C với đúng sợi. Không đổi vị trí, ngưỡng, loại cảm giác hoặc chức năng tủy. Cảnh giác danh sách nhãn ảnh bị biến thành thứ tự hình học.",
};

const endodonticClinical = {
  id: "pulp-clinical-discrimination-v1",
  author: "Vận dụng nội nha theo chuỗi: bệnh sử và thời gian đau sau bỏ kích thích → đáp ứng cảm giác tủy → dấu hiệu khi khám quanh chóp và phim → khả năng phân biệt hoặc dữ kiện còn thiếu. Giữ sự khác nhau giữa đánh giá cảm giác và tưới máu, trạng thái tủy và mô quanh chóp. Với ca giả định, chỉ đưa các phát hiện làm thay đổi suy luận. Ví dụ câu tốt hỏi khả năng phù hợp nhất khi PDF hỗ trợ cụm dữ kiện, hoặc hỏi cần thêm thông tin khi hai khả năng còn cùng hợp lý. Một dấu hiệu dương hay âm đơn độc không xác nhận mô bệnh học. Chỉ định cũ chỉ hỏi theo phạm vi giáo trình, tránh suy thành hướng dẫn áp dụng chung.",
  review: "Phân riêng đau tự phát, kéo dài sau bỏ kích thích, thử lạnh/điện, gõ và hình ảnh. Kết quả thử cảm giác không trực tiếp đo tưới máu. Các chỉ định trong nguồn chỉ có giá trị trong điều kiện giáo trình được hỏi. Một phim hay một triệu chứng không đủ xác nhận bệnh.",
};

export function quizAssessmentSkills(coreText: string) {
  const source = indexDocumentSource(coreText).flatMap(({ blocks }) =>
    blocks.filter(({ kind }) => kind === "prose" || kind === "list").map(({ text }) => text)).join("\n");
  const pulp = /tủy|tuỷ|endodont|quanh chóp/iu.test(source);
  const anatomy = pulp && /myelin|a\s*[-–]?\s*δ|chức năng|mạch máu|mô học/iu.test(source);
  const clinical = pulp && /viêm\s*t[ủu]y|viêm\s*tuỷ|tủy hoại tử|tuỷ hoại tử|chẩn đoán phân biệt/iu.test(source) &&
    /đau (?:tự phát|tự nhiên|kéo dài|buốt)|bệnh sử|không (?:có phàn nàn|đáp ứng)/iu.test(source) &&
    /thử (?:lạnh|điện|nghiệm)|x-quang|gõ ngang|gõ dọc|thực thể/iu.test(source);
  const selected = [common, ...(anatomy ? [endodonticAnatomy] : []), ...(clinical ? [endodonticClinical] : [])];
  return { ids: selected.map(({ id }) => id), clinical, author: selected.map(({ author }) => author).join("\n"),
    review: selected.map(({ review }) => review).join("\n") };
}

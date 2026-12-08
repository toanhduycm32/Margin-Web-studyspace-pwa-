import { indexDocumentSource } from "../shared/document-source";
import { sourceLearningDemands } from "../shared/education";
import { selectMedicalProfiles } from "../shared/medical-context";
import { professionalBackground } from "./assessment-methods";

export function quizQualityContext(source: string) {
  const units = indexDocumentSource(source).flatMap(({ blocks }) =>
    blocks.filter(({ kind }) => kind === "prose" || kind === "list").map(({ text }) => text.normalize("NFC")));
  const prose = units.join("\n\n");
  const demanding = units.filter((unit) => sourceLearningDemands(unit).reasoning);
  const guidance = [
    "Lập trong lúc đọc bản đồ các quan hệ quan trọng theo đề mục. Mỗi đích là một nhận định có chủ thể, quan hệ và điều kiện đủ để nhận ra nó. Chọn một việc người học phải làm cho từng câu. Hai câu chỉ đổi cách hỏi nhưng vẫn giải bằng cùng một nhận định là một đích. Một đoạn có thể có nhiều đích nếu mỗi đích cần một quan hệ khác.",
    "Ví dụ về đích và phạm vi: ‘Ở mẫu kín sau hiệu chuẩn, chỉ số M tăng’ đủ rõ để hỏi điều kiện đo hoặc chiều thay đổi. ‘Chỉ số’, ‘mệnh đề’ và ‘mẫu kín’ mới chỉ là đề mục. Nếu bài đo cả M lẫn N, chỉ gắn câu hỏi về N vào đích M khi câu thật sự yêu cầu so sánh cả hai.",
    "Chọn đúng chi tiết quyết định trước khi viết câu. Giữ đối tượng, đại lượng, đơn vị, nhóm so sánh, thời điểm và mọi điều kiện có thể đổi khóa. Ví dụ số hạt nhiều hơn không chứng minh nồng độ cao hơn khi thể tích chưa biết. Hai chỉ số cùng đo trong một khảo sát vẫn là hai chỉ số. Dẫn tất cả đoạn chứa tiền đề, gồm định nghĩa hàng/cột khi dùng bảng đã đọc rõ.",
    "Dùng câu một đáp án tốt nhất nếu tiêu chí dẫn đến một lựa chọn. Khi nguồn chứng minh hai hệ quả độc lập dưới cùng điều kiện, có thể hỏi chọn nhiều. Ví dụ P làm tăng M và giảm N khi có C. ‘M tăng’ và ‘N giảm’ đều đúng; đổi chiều tác động là nhiễu gần. Nêu C trong câu dẫn. Nếu chỉ chứng minh được thay đổi của M, hỏi riêng về M.",
    "Trong ca, cho đủ dữ kiện quyết định và nêu rõ việc cần làm, chẳng hạn diễn giải dấu hiệu hoặc xác định thông tin cần bổ sung. Một dấu hiệu gợi ý chưa đủ để xác nhận chẩn đoán khi thiếu tiêu chí phân biệt. Với nguồn chưa đủ hoặc còn mâu thuẫn, hỏi quan hệ hẹp hơn hoặc nêu giới hạn. Giải thích vì sao từng lựa chọn phù hợp hoặc sai bằng chính điều kiện hoặc cơ chế.",
    ...selectMedicalProfiles(prose).slice(0, 2).map(({ name, relations, traps, construction }) =>
      `${name}. ${relations}. Cặp dễ nhầm: ${traps}. ${construction}`),
    ...professionalBackground(prose).slice(0, 1).map(({ text }) =>
      "Kiến thức nền giúp chọn cách đọc. Mọi đáp án vẫn cần chứng cứ trực tiếp trong PDF. " + text),
    "Dùng tiếng Việt rõ và tự nhiên. Giữ ký hiệu, đơn vị và tên quốc tế có nghĩa. Viết nhất quán các từ như ngà răng, mô quanh chóp, thám châm và màng sinh học. Soát lỗi đánh máy, lặp từ và trộn ngôn ngữ. Để mã đoạn và số trang ở trường evidence để Reader tự hiển thị. Câu dẫn không tự chép đáp án rồi hỏi lại đúng dữ kiện đó.",
  ];
  return { prompt: guidance.join("\n"), reasoning: demanding.length > 0 };
}

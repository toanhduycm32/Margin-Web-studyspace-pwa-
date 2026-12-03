// Original instructional examples. These are never answer evidence for user documents.
// Book premises were inspected in the private 222-page fixture; page numbers are PDF pages.
type Calibration = { subjects: string[]; source: string; premise: string; target: string; objective: string;
  question: string; options: string[]; correct: number[]; explanation: string; defect: string };
export const MEDICAL_CALIBRATION: Calibration[] = [
  { subjects: ["dental_anatomy", "anatomy", "histology"], source: "Răng Hàm Mặt, bài 1, PDF 9–11",
    premise: "Men phủ ngà thân răng; xê măng phủ ngà chân răng; dây chằng quanh răng nằm giữa xê măng và xương ổ răng.",
    target: "Quan hệ giữa vị trí và mô phủ", objective: "Phân biệt mô phủ theo phần của răng",
    question: "Khi đối chiếu thân và chân răng, những mô tả vị trí nào phù hợp với cấu tạo được học?",
    options: ["Men phủ mặt ngoài ngà thân răng.", "Xê măng phủ mặt ngoài ngà chân răng.", "Dây chằng quanh răng nằm giữa men và ngà thân răng.", "Men ngăn cách xê măng với xương ổ răng."], correct: [0, 1],
    explanation: "Hai mô phủ thuộc hai vùng khác nhau; dây chằng nằm giữa xê măng và xương ổ, nên hai lựa chọn sau đảo liên quan giải phẫu.",
    defect: "Nhiễu 'gan phủ răng' quá xa kiến thức. Hỏi lại tên men ở câu tiếp theo chỉ lặp đường giải. Không dịch cementum thành xi măng vật liệu." },
  { subjects: ["physiology"], source: "OpenStax Anatomy and Physiology 2e §20.2",
    premise: "Trong mô hình dòng chảy, giữ chênh áp và các yếu tố còn lại: sức cản tăng làm lưu lượng giảm.",
    target: "Chiều quan hệ sức cản–lưu lượng", objective: "Dự đoán biến đổi khi giữ chênh áp",
    question: "Giữ nguyên chênh lệch áp suất hai đầu mạch. Nếu sức cản tăng, kết quả nào phù hợp với mô hình?",
    options: ["Lưu lượng giảm.", "Lưu lượng tăng.", "Lưu lượng không đổi.", "Lưu lượng đổi hướng."], correct: [0],
    explanation: "Chênh áp cố định làm chiều thay đổi của lưu lượng ngược với sức cản; chưa có căn cứ cho đổi hướng.",
    defect: "Bỏ điều kiện chênh áp nhưng giữ khóa làm câu thiếu giả định. Thêm 'một bệnh nhân' không tạo suy luận lâm sàng." },
  { subjects: ["biochemistry", "pharmacology"], source: "OpenStax Biology 2e §6.5, competitive inhibition",
    premise: "Chất ức chế cạnh tranh tranh vị trí hoạt động với cơ chất; tăng cơ chất đủ cao có thể vượt ảnh hưởng trong mô hình này.",
    target: "Cạnh tranh tại vị trí hoạt động", objective: "Nối vị trí gắn với đáp ứng khi tăng cơ chất",
    question: "Trong mô hình ức chế cạnh tranh đã nêu, những diễn giải nào đúng?",
    options: ["Cơ chất và chất ức chế cạnh tranh vị trí hoạt động.", "Tăng cơ chất có thể giảm ảnh hưởng ức chế.", "Chất ức chế bắt buộc phá hủy vĩnh viễn enzyme.", "Tăng cơ chất không thể ảnh hưởng cạnh tranh."], correct: [0, 1],
    explanation: "Cạnh tranh gắn giải thích đáp ứng với cơ chất; không đồng nghĩa phá hủy enzyme hoặc mọi loại ức chế.",
    defect: "Dùng quy tắc này cho mọi thuốc là mở rộng không có căn cứ. Tên thuốc hay liều không nằm trong tiền đề không được thêm vào." },
  { subjects: ["endodontics", "pathology"], source: "Răng Hàm Mặt, bài 7, PDF 159–160",
    premise: "Tủy nằm trong khoang cứng không giãn nở; mạch qua lỗ hẹp; rối loạn lưu thông ảnh hưởng dinh dưỡng tủy.",
    target: "Không gian giải phẫu và hệ quả tuần hoàn", objective: "Giải thích vì sao tổn thương tuần hoàn có ý nghĩa ở tủy",
    question: "Những nhận xét nào nối đúng cấu trúc khoang tủy với hệ quả được giáo trình mô tả?",
    options: ["Khoang cứng hạn chế khả năng giãn nở của mô tủy.", "Rối loạn lưu thông có thể ảnh hưởng dinh dưỡng tủy.", "Khoang tủy giãn rộng tự do khi tăng áp lực.", "Lỗ vào hẹp bảo đảm lưu thông không bị ảnh hưởng."], correct: [0, 1],
    explanation: "Giới hạn cơ học và đường vào hẹp là hai quan hệ cần giữ; hai nhiễu đảo giới hạn thành khả năng bảo vệ tuyệt đối.",
    defect: "Không được tự đổi HTMM thành hydroxyapatite. Câu chỉ hỏi 'tủy ở đâu' chưa đánh giá mục tiêu cơ chế này." },
  { subjects: ["pediatric_dental", "diagnostics", "internal"], source: "AAPD 2026 Pulp Therapy, diagnostic section, PDF 1–2",
    premise: "Đánh giá tủy cần phối hợp bệnh sử, khám và thử nghiệm phù hợp; riêng thử cảm giác không xác lập đầy đủ mức viêm/khả năng lành.",
    target: "Giới hạn kết luận từ một thử nghiệm", objective: "Nhận ra điều chưa đủ để quyết định",
    question: "Một răng vĩnh viễn non đáp ứng với thử cảm giác. Chưa có bệnh sử và kết quả khám khác. Những kết luận nào có căn cứ?",
    options: ["Cần phối hợp thêm thông tin trước khi đánh giá tình trạng tủy.", "Đáp ứng này chưa tự xác định đầy đủ khả năng lành của tủy.", "Đáp ứng này đủ để chọn một điều trị cuối cùng.", "Có thể bỏ qua giai đoạn phát triển chân răng."], correct: [0, 1],
    explanation: "Thử nghiệm là một phần đánh giá; không thay thế dữ kiện còn thiếu hoặc điều kiện phát triển chân răng.",
    defect: "Khóa 'điều trị ngay bằng X' không đủ dữ kiện. Đây là ví dụ bổ sung từ nguồn AAPD, không giả làm câu lấy từ sách hiện tại." },
  { subjects: ["periodontology"], source: "Răng Hàm Mặt, bài 3, PDF 34–35",
    premise: "Lợi dính bám chắc vào màng xương; niêm mạc xương ổ lỏng lẻo hơn; ranh giới lợi–niêm mạc phân định hai vùng.",
    target: "Liên quan giải phẫu với tính di động", objective: "Phân biệt hai vùng lân cận theo cùng tiêu chí",
    question: "Khi so sánh lợi dính và niêm mạc xương ổ, nhận định nào phù hợp nhất với mô tả giải phẫu trong bài?",
    options: ["Lợi dính bám chắc hơn niêm mạc xương ổ.", "Hai vùng đều di động giống nhau.", "Niêm mạc xương ổ bám chắc hơn lợi dính.", "Ranh giới lợi–niêm mạc nằm giữa men và ngà."], correct: [0],
    explanation: "Tiêu chí là mức bám/di động; lựa chọn đảo mức bám hoặc nhầm ranh giới giải phẫu không đáp ứng tiêu chí.",
    defect: "Lấy độ sâu rãnh lợi đơn độc làm chẩn đoán bệnh ngoài tiền đề là thiếu căn cứ; câu phục hình không liên quan không thuộc mục này." },
  { subjects: ["cariology", "microbiology"], source: "Răng Hàm Mặt, bài 6, PDF 142",
    premise: "Nước bọt hỗ trợ làm sạch; ion hỗ trợ tái khoáng; bicarbonate tham gia hệ đệm.",
    target: "Các cơ chế bảo vệ khác nhau của nước bọt", objective: "Phân biệt làm sạch cơ học với vai trò hóa học",
    question: "Những liên hệ nào phù hợp với vai trò bảo vệ của nước bọt được bài mô tả?",
    options: ["Dòng chảy hỗ trợ loại mảnh vụn.", "Bicarbonate tham gia quá trình đệm.", "Quá trình đệm chỉ là loại mảnh vụn bằng dòng chảy.", "Ion tái khoáng có vai trò duy nhất là tăng lưu lượng."], correct: [0, 1],
    explanation: "Làm sạch và đệm là hai cơ chế khác nhau; không gán chức năng cơ học cho mọi thành phần.",
    defect: "Tự sửa đơn vị fluor bị hỏng hoặc thêm ngưỡng điều trị để làm câu khó là không hợp lệ." },
  { subjects: ["prevention", "epidemiology", "geriatric"], source: "Răng Hàm Mặt, bài 11, PDF 211",
    premise: "Chăm sóc ban đầu cần cộng đồng tham gia và kỹ thuật có cơ sở khoa học được cộng đồng chấp nhận.",
    target: "Sự thích hợp của biện pháp trong bối cảnh", objective: "Áp dụng hai tiêu chí cùng lúc",
    question: "Theo hai tiêu chí trong bài, nhóm xây dựng chương trình chăm sóc nên xem xét những yếu tố nào?",
    options: ["Cơ sở khoa học của kỹ thuật.", "Khả năng chấp nhận của cộng đồng.", "Chỉ mức độ mới của thiết bị.", "Chỉ giá thành cao của kỹ thuật."], correct: [0, 1],
    explanation: "Bằng chứng và sự chấp nhận là hai điều kiện nêu trong bài; mới hoặc đắt không tự thay thế chúng.",
    defect: "Dùng tỷ lệ dịch tễ năm 2000 như số liệu hiện tại là sai bối cảnh. Nêu hai đáp án hợp lý nhưng khóa một làm câu mơ hồ." },
];

export function medicalCalibration(subjects: string[]): string {
  const selected = subjects.map((subject) => MEDICAL_CALIBRATION.find((c) => c.subjects.includes(subject))).find(Boolean);
  if (!selected) return "Không có ví dụ chuyên khoa khớp trực tiếp; xây câu từ chính nguồn, không mượn tình huống xa chủ đề.";
  // Full worked examples remain inspectable for development. Several use this
  // exact textbook; sending their facts and options into runtime requests made
  // the model reproduce their questions even when told not to copy them.
  return `Kỹ năng cần áp dụng: ${selected.objective}. Lỗi chuyên khoa cần tránh: ${selected.defect} Dùng một quan hệ khác trong chính phần PDF đang xét; ghi chứng cứ của phần đó.`;
}

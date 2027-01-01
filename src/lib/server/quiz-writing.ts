import type {Role} from "./autonomous-study-provider";

// Synthetic examples teach the decision and the traps. Only one travels with a batch.
const examples:Record<Role,string>={
  Q01:"Một mục. Kiểm tra thuộc tính phân biệt hoặc ngoại lệ. Giả sử mẫu còn hiệu lực dưới 5 phút. Hỏi ‘Ở những thời điểm nào mẫu còn hiệu lực?’ Các mốc 4, 5, 4,5 và 6 phút. Chỉ 4 và 4,5 đúng vì 5 đã chạm biên. Không đổi ‘dưới’ thành ‘tối đa’.",
  Q02:"Một bài. Đổi một điều kiện, giữ các điều kiện khác cố định và suy ra hệ quả. Giả sử van chỉ mở khi áp lực vượt 8, đèn sáng khi van mở. Hỏi ‘Áp lực từ 7 tăng tới 8. Trạng thái nào xuất hiện?’ Van đóng và đèn tắt đúng. Van mở và đèn sáng sai vì chưa vượt ngưỡng. Dùng cơ chế thực, tránh các cặp đối lập dễ đoán.",
  Q03:"Ít nhất hai bài cùng cần thiết cho một quyết định. Giả sử chỉ dùng máy đã hiệu chuẩn và nhận số đo từ 8. Hỏi ‘Những mẫu nào đủ điều kiện nhận?’ Bốn mẫu lần lượt có số đo 9 chưa chuẩn, 8 đã chuẩn, 7 đã chuẩn, 9 đã chuẩn. Nhận hai mẫu đã chuẩn đạt ngưỡng. Bỏ một quy tắc sẽ nhận nhầm thêm mẫu.",
  Q04:"Một bài. Viết ca lâm sàng có đối tượng, diễn tiến và dấu hiệu phân biệt. Giả sử X gây đau thoáng qua, Y gây đau dai dẳng. Hỏi ‘Người bệnh hết đau ngay khi hết kích thích. Những nhận định nào phù hợp?’ Chọn hai hệ quả độc lập có căn cứ. Đổi sang đau kéo dài phải làm thay đổi khóa. Tránh nêu chẩn đoán cần tìm trong ca.",
  Q05:"Ca lâm sàng cần ít nhất hai bài. Ví dụ giả, can thiệp X có tiêu chí tuổi và chống chỉ định Z. Hỏi ‘Người bệnh đủ tuổi nhưng đang có Z. Những nhận định nào phù hợp khi cân nhắc X?’ Phân biệt đạt tiêu chí tuổi với đủ điều kiện can thiệp. Bỏ Z hoặc đổi tuổi phải làm thay đổi ít nhất một lựa chọn đúng. Không tự thêm khuyến cáo."
};

export function quizWriting(role:Role,ids:string[]){
  return [
    "Output Gate og1 · "+role+" · Viết "+ids.length+" câu độc lập theo thứ tự ids. Mỗi ID xuất hiện đúng một lần. Mỗi câu kiểm tra một trọng tâm khác. Tự sửa tại chỗ trước khi trả trong cùng lượt, giữ nguyên ID.",
    "Viết như đề thi thật. Câu hỏi trực tiếp có chủ thể, đủ dữ kiện, điều kiện và một yêu cầu rõ ràng, kết thúc bằng dấu hỏi. Người học không nhìn thấy tài liệu. Giấu PDF và tất cả tiêu đề đi, nếu câu còn phụ thuộc vào đoạn nào đó thì viết lại bằng kiến thức hoặc tình huống cụ thể.",
    "Cấm hỏi nội dung đoạn trích, bài nào, trang nào hoặc mở đầu bằng ‘dựa trên’, ‘theo tài liệu’, ‘kết hợp bài’. Không đưa số trang, tên bài dùng để dẫn nguồn, mã P/L/F, ID hay thứ tự đáp án vào stem, text, rationale, explanation. Chỉ ghi mã P thật trong sources của từng phương án.",
    "Ví dụ giả chỉ hướng dẫn cách thiết kế, không dùng dữ kiện này cho bộ đề. "+examples[role],
    "Bốn lựa chọn đồng dạng, chính xác hai hoặc ba đúng. Viết cả bốn thành các đối tượng riêng có cờ correct kiểu boolean. Kiểm đếm lại các cờ. Nếu chỉ một đúng, sửa nội dung phương án trước khi đặt lại khóa. Không lật cờ tùy tiện. Nhiễu sát nghĩa do nhầm điều kiện, cơ chế hoặc ngoại lệ, độ dài tương đương. Không lộ đáp án trong đề.",
    "Tự giải từng câu bằng nguyên văn đã cấp. Kiểm từng lựa chọn kể cả nhiễu về đối tượng, thời điểm, chiều suy luận, dấu biên, đơn vị, điều kiện cần và đủ. rationale nêu lý do cụ thể. explanation giải thích cơ chế chung, độc lập với thứ tự khi tráo. Thiếu căn cứ thì thu hẹp phát biểu hoặc ghi rõ giới hạn, giữ đủ câu. Không bịa nguồn.",
    'Chỉ trả JSON {"items":[{"id":"…","stem":"…?","complexity":"…","options":[{"text":"…","correct":true,"rationale":"…","sources":["P1"]},{"text":"…","correct":false,"rationale":"…","sources":["P2"]},{"text":"…","correct":false,"rationale":"…","sources":["P1"]},{"text":"…","correct":true,"rationale":"…","sources":["P2"]}],"explanation":"…"}]}. Thay mọi giá trị mẫu. Đóng mảng options trước explanation. Kiểm lại từng ID và cấu trúc trước khi in một lần.'
  ];
}

# Margin · Nghiệm thu Reader và Study ngày 31/12/2026

Bản cập nhật tách lượt Quiz và Summary. Quiz mới dùng hợp đồng tác giả `og1`. Mỗi Agent tự kiểm trong lần sinh, lưu câu đọc được và giữ rõ tình trạng của câu thiếu khóa hoặc nguồn. Các lượt cũ mở lại theo định danh đã lưu.

Reader mở PDF độc lập với lỗi tải học liệu. Bản mới đối chiếu vị trí đã lưu, giữ lựa chọn sau khi mở lại và hỏi trạng thái Drive trong cùng phiên tải khi mất phản hồi. Worker kiểm phiên và bản mã thực thi trước khi nhận lệnh ghi. Lượt đọc nguội dùng kết nối chỉ đọc. Study cho kết nối lại đúng lượt đang mở và giữ một sự kiện dừng khi cùng yêu cầu được gửi lại.

Mốc xác minh local là 718 ca đạt và 13 ca bỏ qua. TypeScript, bản dựng production và khởi động trên loopback đạt. Phép lập kế hoạch trên PDF 222 trang xác nhận năm vai với 90/45/30/75/60 vị trí. Lượt NVIDIA thật và các phép thử có đăng nhập cần bằng chứng riêng theo [Testing](TESTING.md#reader-and-study-recovery).

Đọc [Context](PROJECT_HANDOFF.md), [Atlas](ATLAS.md) và [Quality Checks](QUALITY_CHECKS.md) để đối chiếu phiên, lịch sử và điều kiện dùng. Kết quả từng lượt thực tế liên kết theo operation và Journal trong hồ sơ riêng của Margin.

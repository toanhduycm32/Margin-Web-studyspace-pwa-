# Margin Quiz V6 · 10 tháng 12 năm 2026

**Đã tạo và đọc lại 875 câu ở local. Học liệu vẫn ở trạng thái một phần.** Bản này nâng cấp từ `48a3140`. Chưa xác nhận triển khai trên Vercel.

- **Sách 222 trang.** Một lượt có khôi phục mất 3 giờ 32 phút 51 giây, gồm thời gian chờ và sửa lỗi. Đã xử lý 133/133 đoạn, trong đó 121 đoạn thuộc phần học. Có câu ở cả 11 chương, 849/1.151 mục tiêu được liên kết và 227 mục trọng tâm còn thiếu. Trang 125 chưa có câu được giữ.
- **Nguyên nhân.** NVIDIA trả 124 lần 429 trong 840 yêu cầu. Reader từng tính cả lần chờ chưa gửi vào số lần thử lại. Bộ lập mục tiêu bỏ sót dải mã dẫn chứng. Đã sửa hai đường xử lý và khôi phục được sáu câu trên hai đoạn trống. Đã nén yêu cầu gộp kết quả từ 4.016.487 xuống 485.898 byte.
- **Phạm vi kiểm chứng.** Sách dùng NVIDIA thật và kho thử local. Đã đối chiếu 1.823 vị trí nguồn, chấm đủ 875 câu và mở lại bài xen kẽ đúng sai được 437 điểm. Chương 10 trang được tiếp tục trong Reader và mở lại từ Drive thật với 33 câu. Hai bản TXT riêng đã được tải lại và kiểm tra. Không đưa học liệu vào Git.
- **Chất lượng còn mở.** Trong 33 câu đã đọc kỹ, 12 câu có thể giữ, 17 câu cần sửa và 4 câu nên thay. Bộ toàn sách có 45 câu lâm sàng. Chưa thẩm định từng câu. Đã xử lý mã nội bộ trong lời giải khi hiển thị. Tám câu cùng đề ở trang 210 đã dẫn tới thay đổi hướng dẫn lập mục tiêu, chưa có lượt AI mới để xác nhận hiệu quả.
- **Kiểm tra mã.** Bản chọn cho GitHub qua 354 kiểm thử offline, bỏ qua 9, qua TypeScript và build production. Bước tiếp theo là sửa có chọn lọc các câu đã đánh dấu, đối chiếu các mục còn thiếu và xác minh trên Reader trước khi coi học liệu là hoàn tất.

[Phân tích lượt chạy và giới hạn](AI_QUALITY_DECISIONS.md) · [Bản đồ mã nguồn](ATLAS.md) · [Kiến trúc](ARCHITECTURE.md)

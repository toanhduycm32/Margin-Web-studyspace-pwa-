# Margin · Quiz trial ngày 14/12/2026

Margin tạo, lưu và mở lại được **19 câu** trong **93,7 giây**. Bộ câu hỏi được lưu với trạng thái **hoàn thành một phần**, phủ 18 trong 29 mục tiêu đánh giá đã xác định.

## Phạm vi thử

- Bản mã thử là `f22036d00f1f933df39700bc82970fadd30ce4ae`. Đầu vào là bản trích 10 trang của bài Bệnh lý tủy răng từ giáo trình 222 trang.
- Trình thử tải PDF, trích xuất chữ và gọi các route của ứng dụng để khởi tạo, tạo theo phần, lưu và đọc lại. Phiên đăng nhập và kho Drive được mô phỏng cục bộ. NVIDIA chạy thật.
- Quiz dùng luồng V6 mặc định bằng `nvidia/nemotron-3.5-super-vl-120b-a12b`. Cả 25 yêu cầu gửi đi đều trả HTTP 200, với `reasoning_effort=none`. NVIDIA báo tổng cộng 132.767 token đầu vào và đầu ra.

## Kết quả theo trang của bản trích

| Trang | Câu được lưu | Quan sát |
| --- | ---: | --- |
| 1–2 | 8 | Còn 3 mục tiêu chưa có câu đạt. |
| 3 | 3 | 3 câu nháp khác bị giữ vì chưa xác nhận được đáp án hoặc tiền đề. |
| 4–5 | 8 | Kế hoạch vẫn báo một đề mục phân loại thiếu câu có nguồn. |
| 6–7 | 0 | Cả 5 câu nháp bị giữ ở bước kiểm chứng. |
| 8–10 | 0 | Các trang tự lượng giá và tài liệu tham khảo được loại khỏi phạm vi ra câu. |
| **Tổng cộng** | **19** | **18/29 mục tiêu có câu**. Số câu và số mục tiêu là hai thước đo riêng. |

Ứng dụng ghi nhận đã đi đến trang 10. Các câu được lưu dẫn về trang 1–5. Bản đọc lại qua API trùng khớp với bản vừa lưu. Chấm bằng chính khóa đáp án của ngân hàng cho kết quả 19/19, xác nhận cơ chế chấm và lưu giữ khóa.

## Chất lượng nội dung

- Cả 77 đoạn trích dẫn kèm theo câu hỏi đều tìm thấy trên các trang được dẫn, sau chuẩn hóa Unicode và khoảng trắng. Phép đối chiếu này xác nhận vị trí trích dẫn.
- Kiểm tra thủ công thấy tiếng Việt đọc được nhưng vẫn có lỗi từ và chính tả, gồm cách ghi tuổi bằng “năm”, một cụm từ lặp khó hiểu trong tình huống và lỗi “liét kê”.
- Một lời giải nói có tám nhóm trong khi đoạn nguồn liệt kê bảy. Đây là lỗi nội dung đã lọt qua kiểm chứng dù trích dẫn đúng trang.
- Khoảng thiếu lớn nhất trong lượt này là trang 6–7. Nhà cung cấp trả kết quả cho các yêu cầu, sau đó Margin không xác nhận được đáp án hoặc tiền đề của các câu trong phần này.

Đây là bằng chứng cho một lượt Quiz chương ngắn chạy qua API local. Kết quả toàn sách, trình duyệt đăng nhập với Google thật, tốc độ trên Vercel và chất lượng chuyên môn toàn ngân hàng vẫn chờ đánh giá. Bộ câu hỏi đầy đủ được lưu riêng trên Google Drive.

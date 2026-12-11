# Margin · 11 tháng 12 năm 2026

**Bản củng cố dựa trên `5b770c8`.** V6 vẫn là cấu hình mặc định. Bản thử chỉ mở khi máy chủ đặt `MARGIN_ADAPTIVE_QUIZ=1` và Reader hỗ trợ. Xem GitHub `main` để tra mã commit phát hành.

- **Đã sửa lỗi thực tế.** Gửi lại yêu cầu lưu của quiz cũ giữ ngân hàng và bài đã chấm, ngay cả sau khi có bản mới. Reader tìm được phiên có bước AI đã ký trước map đầu tiên. Bước sửa cuối không còn bị giới hạn cũ 8 lượt chặn. Dọn theo lô xử lý được trường hợp thử 1.001 bản ghi tạm, giữ nguyên tài nguyên học.
- **Chương 10 trang.** Một lượt NVIDIA có khôi phục, 17 câu, 16/36 mục tiêu liên kết, còn 19 mục trọng tâm. Dùng 30 lượt và 148.006 token trong 2 phút 55 giây. Đã rà cả 17 câu, gồm 2 giữ, 10 sửa và 5 nên thay. Lưu và chấm điểm qua kho thử local. TXT riêng trên Drive đã tải và đối chiếu. Bản 33 câu trước vẫn được giữ.
- **Hiệu năng và reasoning.** Chia lại dữ liệu sách cũ giảm từ 121 xuống 91 đoạn cần AI khi chạy offline. Mẫu high giữ đúng thuộc tính trong khóa nhưng sai trong lời giải. Hướng thử vẫn cần cải thiện chất lượng và đang tắt mặc định.
- **Kiểm chứng.** 363 bài test offline qua, 9 bỏ qua, TypeScript và production build qua. HTTP local xác nhận manifest, bảo vệ khi chưa đăng nhập và đúng OAuth callback. Tái kiểm offline trên bản 33, 17 và 875 câu. Chưa xác nhận deployment Vercel, Reader thật cho kết quả 17 câu hay phiên Drive đồng thời hai tài khoản.
- **Còn mở.** Kiểm và sửa theo từng mệnh đề trong khóa và lời giải. Phục hồi kiến thức và câu đã đạt từ bản trước theo bằng chứng. Sau đó mới xét bật cấu hình mới hoặc thử lại chương dài. Kho phân mảnh, xử lý khi tắt trình duyệt, công cụ ảnh có kiểm soát và giới hạn liên máy chủ vẫn đang ở mức khảo sát.
- **Quy trình phát hành.** Các lượt Building và Updating của Margin mặc định đưa phần đã kiểm chứng lên GitHub `main`, theo [AGENTS.md](AGENTS.md). Lượt phát hành này dùng kiểm tra offline.

[Context](PROJECT_HANDOFF.md) · [Atlas](ATLAS.md) · [Quality Checks](QUALITY_CHECKS.md) · [Báo cáo kỹ thuật](AI_QUALITY_DECISIONS.md)

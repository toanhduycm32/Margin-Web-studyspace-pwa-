# Margin · 14 tháng 12 năm 2026

**Bản hợp nhất từ f62af76.** Mã và bằng chứng thuộc cùng commit với checkpoint này. Đã cập nhật đọc PDF theo phiên bản, đăng nhập và Picker, lưu đồng thời trên Drive, ghi chú theo chương, xuất Markdown riêng, đối chiếu tóm tắt và khôi phục suất trắc nghiệm còn thiếu. [Báo cáo kỹ thuật](AI_QUALITY_DECISIONS.md#offline-consolidation--14-december-2026) · [Atlas](ATLAS.md) · [QC](QUALITY_CHECKS.md).

**Kiểm tra offline.** 459 kiểm thử trong 73 tệp đạt, gồm trích xuất sách 222 trang. TypeScript và build production đạt. Mở bản build trên máy cho kết quả 200 với trang chủ, Reader và manifest. API riêng trả 401 khi chưa đăng nhập và từ chối yêu cầu khác origin với 403. Mô phỏng 12 suất giữ nguyên 8 câu đã đạt và bổ sung 4 suất. Kế hoạch 222 trang phân 293 suất qua 11 chương. Chưa tạo ngân hàng mới hoặc gọi AI thật.

**Giới hạn.** Nemotron vẫn là model chính. Quiz có ngân sách, kiểm chứng Summary và dùng ghi chú trong prompt vẫn tắt mặc định. V6 có thể vượt 300 câu. Mistral chỉ có kiểm thử mô phỏng. Chưa xác minh quyền sử dụng NVIDIA, chất lượng chuyên môn, tốc độ tạo học liệu, Google thật hay iPhone. Khi được phép riêng, kiểm tra chương bệnh lý tủy với nguồn đối chiếu, hai tài khoản và bản xuất trước khi đánh giá toàn sách.

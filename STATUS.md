# Margin · 12 tháng 12 năm 2026

**Bản hợp nhất dựa trên `f63ab90`.** Luồng Quiz có giới hạn và bước kiểm chứng Summary đều tắt mặc định. Phiên cũ và ngân hàng đã lưu tiếp tục dùng dữ liệu cũ.

- **Ngân sách Quiz.** Cố định suất theo nguồn trước khi soạn. Bước đọc thử sách 222 trang cấp 270 suất ở 11 chương. Kiểm qua API với kho thử đạt các ca sửa phạm vi, nguồn sai, worker trùng suất, tiếp tục và mở lại. Thử cơ học nguồn 1.000 vùng hoàn tất đối chiếu phạm vi mà chỉ mang map được chọn.
- **Chất lượng.** Lượt 10 trang gần nhất lưu và mở lại 7/12 câu trong 37 giây, 2 câu lâm sàng, 10 lượt NVIDIA. Đối chiếu toàn bộ 7 câu thấy lỗi nguồn và lời giải. Các kiểm tra mới giữ ca có chứng cứ, chặn lỗi đổi trục hoặc bác nhầm vế, nhưng bước rà soát model vẫn loại một ca đối chứng đã sửa. Chưa đủ điều kiện chạy 222 trang mới.
- **Summary và nguồn.** Kiểm chứng NVIDIA trên ba tình huống tổng hợp đã giữ đoạn đúng, đánh dấu thiếu mục tiêu và loại đoạn đảo điều kiện. Quiz giữ lại chương bị thiếu bookmark và phát hiện nhiều trang chỉ có chữ chân trang. Học liệu thuộc PDF cũ giữ trích dẫn nhưng không nhảy sai sang bản hiện tại.
- **Việc còn mở.** Kiểm lâm sàng độc lập, lượt 222 trang mới và bản xuất của lượt đó, luồng iPhone đã đăng nhập, hai Drive thật đồng thời, quyền Picker hẹp và OCR/bố cục tổng quát. Bộ thử 7 câu là tài liệu đối chiếu một phần.

[Chi tiết kỹ thuật](AI_QUALITY_DECISIONS.md) · [Context](PROJECT_HANDOFF.md) · [Atlas](ATLAS.md) · [Quality Checks](QUALITY_CHECKS.md)

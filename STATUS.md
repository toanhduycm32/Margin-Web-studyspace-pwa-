# Margin — current checkpoint

**Ngày 5 tháng 12 năm 2026. Bản `oo454wpcuGnVVukh0XKm_` đang chạy tại localhost:3000.** Một lượt quiz mới với Nemotron 3.5 Super VL xử lý đủ 222 trang, lưu 205 câu sau 4 phút 55 giây, rồi đạt **241 câu, 11/11 bài, trạng thái hoàn chỉnh** sau hai lần tiếp tục, tổng 9 phút 58 giây. Đã tải lại trang, mở đúng bộ từ Google Drive và dùng liên kết câu đầu nhảy về trang nguồn 10.

**Bốn dải từng thiếu.** 9–26 có 13 câu, 49–59 có 16, 71–79 có 13 và 80–84 có 6. Dải 169–182 là phần cuối cần phục hồi. Có 30 lượt gọi, 5 lần chạm giới hạn đầu ra, 0 HTTP 429. Nhánh `high` chưa được kích hoạt trong lượt này vì các prompt phục hồi đủ điều kiện về số câu đều vượt độ dài cho phép.

**Chất lượng còn thiếu.** Tiếng Việt hiển thị dấu đúng khi đọc lại. Rà mẫu 15 câu thấy lỗi diễn đạt và trộn tiếng Anh. Quét toàn bộ thấy 44 lời giải và 10 câu dẫn còn lẫn mã đoạn. Dải 9–26 thiếu câu gắn nguồn trang 19–24 dù quy trình đã hoàn chỉnh. Giữ kết quả thử này làm mốc cho lần chỉnh prompt và kiểm độ phủ tiếp theo. [Báo cáo và số liệu](SYSTEM_REFINEMENT_REPORT.md#local-full-book-trial-after-the-prompt-update)

import { expect, it } from "vitest";
import { hasVisibleCorruption, polishMedicalTypography } from "./medical-typography";

it("repairs only confirmed Vietnamese slips and degree symbols", () => {
  expect(polishMedicalTypography("Nhận địch về giải phẩu Rạng miệng, 38oC và thai kỹ."))
    .toBe("Nhận định về giải phẫu Răng miệng, 38 °C và thai kỳ.");
  expect(polishMedicalTypography("38 °C, 38 mg, chân răng số 38, chẩn đoán viêm tủy"))
    .toBe("38 °C, 38 mg, chân răng số 38, chẩn đoán viêm tủy");
  expect(polishMedicalTypography("Ý nghĩa của trillion bít hố rãnh"))
    .toBe("Ý nghĩa của trám bít hố rãnh");
  expect(polishMedicalTypography("theo dõi trước khi trăm vĩnh viễn"))
    .toBe("theo dõi trước khi trám vĩnh viễn");
  expect(polishMedicalTypography("Dữ liện từ các đặc điển lâm sàng"))
    .toBe("Dữ liệu từ các đặc điểm lâm sàng");
  expect(polishMedicalTypography("Viêm mô tể bào có thể lan rộng."))
    .toBe("Viêm mô tế bào có thể lan rộng.");
  expect(polishMedicalTypography("Bệnh phát triện; kích thạch mô; chỉ địịnh; hydroksi apatit; Mineral Trioxide Aggreate."))
    .toBe("Bệnh phát triển; kích thích mô; chỉ định; hydroxy apatit; Mineral Trioxide Aggregate.");
  expect(polishMedicalTypography("Ngreso nêu chất vô inorganic khoảng 96%, chất hữu organic khoảng 1%. Tai Unfall sinh hoạt."))
    .toBe("Nguồn nêu chất vô cơ khoảng 96%, chất hữu cơ khoảng 1%. Tai nạn sinh hoạt.");
  expect(polishMedicalTypography("Tên nhóm là Inorganic; tác giả Ngreso có trích dẫn."))
    .toBe("Tên nhóm là Inorganic; tác giả Ngreso có trích dẫn.");
  expect(polishMedicalTypography("Thám chám không được dùng để biến đổi tổn thương nguồn."))
    .toBe("Thám châm không được dùng để biến đổi tổn thương nguồn.");
  expect(polishMedicalTypography("Dinh nương tủy răng và chức năng dinh nương"))
    .toBe("Dinh dưỡng tủy răng và chức năng dinh dưỡng");
  expect(polishMedicalTypography("Thử tuxley âm tính. Tuxley chết. Tác giả Tuxley."))
    .toBe("Thử tủy âm tính. Tủy chết. Tác giả Tuxley.");
  expect(polishMedicalTypography("Thử tlymouth âm tính. Tác giả Tlymouth."))
    .toBe("Thử tủy âm tính. Tác giả Tlymouth.");
  expect(polishMedicalTypography("Thử nghiệm tuxley âm tính cho thấy tuxley không đáp ứng. Tủy chết và tuxley hoại tử."))
    .toBe("Thử nghiệm tủy âm tính cho thấy tủy không đáp ứng. Tủy chết và tủy hoại tử.");
  expect(polishMedicalTypography("Sâu lộ tuxley. Tổn thương do taiungan điều trị."))
    .toBe("Sâu lộ tủy. Tổn thương do tai nạn điều trị.");
  expect(polishMedicalTypography("Sợi Aδ có myelinh. Sợi C không có myelin."))
    .toBe("Sợi Aδ có myelin. Sợi C không có myelin.");
  expect(polishMedicalTypography("Xác định loại sifer. Đây là kết quả thử gộ, không phải thử lạnh."))
    .toBe("Xác định loại sợi. Đây là kết quả thử gõ, không phải thử lạnh.");
  expect(polishMedicalTypography("Khám lâm sắc. Mạch máu dồi dắp. Không khí sot dưới đáy."))
    .toBe("Khám lâm sàng. Mạch máu dồi dào. Không khí sót dưới đáy.");
  expect(polishMedicalTypography("Sותר đoạn về điều trị. Sותר với trang 6. Từ Sותר xuất hiện trong trích dẫn."))
    .toBe("Trái với đoạn về điều trị. Trái với trang 6. Từ Sותר xuất hiện trong trích dẫn.");
});

it("finds provider script contamination and fused words without rejecting quoted source terms", () => {
  expect(hasVisibleCorruption("Hố rãnh được 介绍 rõ trong nguồn.")).toBe(true);
  expect(hasVisibleCorruption("Chỉ định của việcpositories bít hố rãnh")).toBe(true);
  expect(hasVisibleCorruption("Đọc về hội chứng Müllerian", "Hội chứng Müllerian"))
    .toBe(false);
  expect(hasVisibleCorruption("Chọn fill_trám", "Nguồn ghi trám răng")).toBe(true);
  expect(hasVisibleCorruption("phương pháp tram kiểm soát sâu răng", "trám kiểm soát sâu răng")).toBe(true);
  expect(hasVisibleCorruption("NC cầu răng", "trám bít hố rãnh")).toBe(true);
  expect(hasVisibleCorruption("răng hàm dưới cấn sâu", "răng hàm dưới sâu nặng")).toBe(true);
  expect(hasVisibleCorruption("trám kiểm soát sâu răng", "trám kiểm soát sâu răng")).toBe(false);
  expect(hasVisibleCorruption("Men răng phủ ngoài ngà thân răng.")).toBe(false);
});

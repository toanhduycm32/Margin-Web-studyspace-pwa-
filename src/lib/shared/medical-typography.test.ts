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

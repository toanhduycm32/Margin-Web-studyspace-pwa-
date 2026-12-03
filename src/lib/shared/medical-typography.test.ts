import { expect, it } from "vitest";
import { polishMedicalTypography } from "./medical-typography";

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
});

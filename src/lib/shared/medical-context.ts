// Construction knowledge, not an answer database. Source roles and inspected references
// are maintained in VIETNAMESE_LEARNING_CONTEXT.md. Only matching profiles enter a call.
import { medicalCalibration } from "./medical-calibration";

type Profile = { id: string; name: string; terms: string[]; relations: string; traps: string; construction: string };
const profile = (id: string, name: string, terms: string, relations: string, traps: string, construction: string): Profile =>
  ({ id, name, terms: terms.split("|"), relations, traps, construction });

export const MEDICAL_PROFILES: Profile[] = [
  profile("anatomy", "Giải phẫu", "giải phẫu|anatomy|thần kinh|cơ nhai|động mạch", "cấu trúc → vị trí/liên quan → động tác/chi phối", "đảo bên, mặt, nhánh, cấu trúc lân cận", "Cho quan hệ không gian hoặc thiếu hụt chức năng có trong bài; hỏi cấu trúc và lý do, không đoán hình không đọc được."),
  profile("physiology", "Sinh lý", "sinh lý|physiology|điều hòa|lưu lượng|áp suất", "biến số → thay đổi có hướng → phản hồi trong điều kiện xác định", "đảo chiều, nhầm biến giữ cố định với biến thay đổi", "Dự đoán hệ quả sau một thay đổi; nêu điều kiện bất biến. Phân biệt cơ chế với tên hiện tượng."),
  profile("biochemistry", "Hóa sinh", "hóa sinh|biochemistry|enzyme|enzym|chuyển hóa|cơ chất", "cấu trúc phân tử → hoạt tính; cơ chất → enzyme → sản phẩm và điều hòa", "nhầm xúc tác với cân bằng, đồng hóa với dị hóa, vị trí với tốc độ", "Dự đoán chất tích lũy khi một bước bị chặn nếu nguồn có chuỗi; không suy bệnh chỉ từ một chỉ số."),
  profile("histology", "Mô học", "mô học|histology|biểu mô|mô liên kết|tiêu bản", "tế bào → tổ chức mô → chức năng; tầng/lớp và ranh giới", "nhầm tế bào với chất nền, mô bình thường với tổn thương", "So sánh hai mô cùng tiêu chí; chỉ nhận diện ảnh nếu nguồn mô tả đặc điểm nhìn thấy."),
  profile("embryology", "Phôi thai và phát triển", "phôi|embryology|ngoại bì|trung mô|phát triển sọ mặt", "nguồn gốc → giai đoạn → cấu trúc trưởng thành", "đảo thời điểm, nhầm nguồn gốc với vị trí sau sinh", "Trình tự hình thành và hệ quả gián đoạn có căn cứ; không suy dị tật ngoài bài."),
  profile("genetics", "Di truyền", "di truyền|genetic|nhiễm sắc thể|đột biến|alen", "kiểu gen → biểu hiện dưới mô hình di truyền nêu rõ", "nguy cơ với chắc chắn, trội với phổ biến, mang gen với mắc bệnh", "Phân tích phả hệ hoặc xác suất chỉ khi đủ giả định; giữ độ thâm nhập và quần thể nếu nguồn nêu."),
  profile("microbiology", "Vi sinh", "vi sinh|microbiology|vi khuẩn|virus|nấm|biofilm", "tác nhân → đường lây/cư trú → cơ chế gây bệnh → phát hiện", "cư trú với nhiễm bệnh, phát hiện với nguyên nhân, kháng thuốc với độc lực", "Phân biệt hai cơ chế hoặc ý nghĩa xét nghiệm; không mặc định mọi vi khuẩn cần kháng sinh."),
  profile("immunology", "Miễn dịch", "miễn dịch|immunology|kháng thể|kháng nguyên|lympho|bổ thể", "nhận diện → tế bào/chất trung gian → đáp ứng và điều hòa", "bẩm sinh với thích ứng, kháng nguyên với kháng thể, bảo vệ với quá mẫn", "Nối cơ chế với hệ quả; so sánh đáp ứng theo thời điểm/phơi nhiễm có trong bài."),
  profile("pathology", "Bệnh học và sinh lý bệnh", "bệnh sinh|pathology|sinh lý bệnh|tổn thương|hoại tử|viêm", "nguyên nhân/yếu tố nguy cơ → cơ chế → tổn thương → biểu hiện/biến chứng", "tương quan với nhân quả, triệu chứng với tổn thương, cấp với mạn", "Dự đoán hệ quả hoặc phân biệt giai đoạn; giữ giới hạn phân loại và bằng chứng hình thái."),
  profile("pharmacology", "Dược lý và gây tê", "dược lý|pharmacology|dược động|dược lực|thuốc|gây tê|kháng sinh", "đích tác động → hiệu quả/bất lợi; hấp thu/phân bố/chuyển hóa/thải trừ", "tác dụng với chỉ định, cơ chế với đường dùng, tương tác với chống chỉ định tuyệt đối", "Đổi một điều kiện người dùng thuốc rồi hỏi giới hạn áp dụng; không tự thêm thuốc, liều, ngưỡng hay phác đồ."),
  profile("epidemiology", "Dịch tễ và thống kê", "dịch tễ|epidemiology|thống kê|nguy cơ tương đối|độ nhạy|độ đặc hiệu", "thiết kế → mẫu/sai lệch → chỉ số → phạm vi kết luận", "nguy cơ với odds, hiện mắc với mới mắc, ý nghĩa thống kê với lâm sàng", "Diễn giải bảng và điều kiện suy luận; không biến nghiên cứu quan sát thành thử nghiệm nhân quả."),
  profile("internal", "Nội khoa", "nội khoa|internal medicine|tim mạch|hô hấp|tiêu hóa|thận|nội tiết", "hội chứng → cơ chế → chẩn đoán phân biệt và xét nghiệm", "một dấu hiệu với chẩn đoán xác định, xác suất với chắc chắn", "Ca cần dữ kiện phân biệt; nếu thiếu thì hỏi thông tin còn cần, không tự hoàn thiện bệnh cảnh."),
  profile("surgery", "Ngoại khoa và cấp cứu", "ngoại khoa|surgery|cấp cứu|chấn thương|phẫu thuật|đường thở", "tổn thương → nguy cơ tức thời → ưu tiên → điều kiện can thiệp", "điều trị cuối cùng với ổn định ban đầu, chỉ định với chống chỉ định", "Hỏi ưu tiên theo tiêu chí rõ và dữ kiện nguồn; không tạo thủ thuật nguy hiểm để làm nhiễu."),
  profile("pediatrics", "Nhi khoa", "nhi khoa|pediatric|trẻ em|trẻ sơ sinh|trẻ nhỏ", "tuổi/giai đoạn phát triển → biểu hiện và giới hạn đánh giá", "áp ngưỡng người lớn cho trẻ, tuổi đời với tuổi phát triển", "Bảo toàn tuổi, cân nặng nếu ảnh hưởng đáp án; không tự tạo liều theo cân nặng."),
  profile("obstetrics", "Sản phụ khoa", "sản khoa|phụ khoa|thai kỳ|obstetric|mang thai", "thời kỳ sinh sản/thai kỳ → thay đổi → nguy cơ và điều kiện xử trí", "tuổi thai với tuổi mẹ, biểu hiện sinh lý với bệnh lý", "Giữ tuổi thai và tình trạng mẹ/thai; không suy xử trí khi thiếu dữ kiện quyết định."),
  profile("neurology", "Thần kinh", "thần kinh học|neurology|liệt|phản xạ|đường dẫn truyền|bó tháp", "đường dẫn truyền → định khu → bên và kiểu thiếu hụt", "trung ương với ngoại biên, bên tổn thương với bên biểu hiện", "Kết hợp dấu hiệu phân biệt để định khu; không đặt khóa từ một triệu chứng chung."),
  profile("infection", "Truyền nhiễm", "truyền nhiễm|infectious|nhiễm trùng|nhiễm khuẩn|lây nhiễm", "phơi nhiễm → đường vào → đáp ứng → xét nghiệm theo thời điểm", "nhiễm với bệnh, nguy cơ với xác nhận, phòng ngừa với điều trị", "Ca có thời gian và bối cảnh khi nguồn hỗ trợ; phân biệt xét nghiệm sàng lọc/xác nhận."),
  profile("dermatology", "Da liễu và niêm mạc", "da liễu|dermatology|ban da|mụn nước|niêm mạc|loét", "tổn thương cơ bản → phân bố/diễn biến → phân biệt", "mô tả hình thái với tên bệnh, một vị trí với căn nguyên", "Mô tả có cấu trúc; không tưởng tượng hình ảnh hoặc tự khẳng định ác tính."),
  profile("diagnostics", "Chẩn đoán hình ảnh và xét nghiệm", "xét nghiệm|radiology|x quang|x-quang|cận lâm sàng|chẩn đoán hình ảnh", "phương pháp → tín hiệu đo → diễn giải → giới hạn", "âm tính với loại trừ tuyệt đối, dấu hiệu với chẩn đoán, độ nhạy với dự báo", "Hỏi xét nghiệm xác lập được điều gì; giữ thời điểm, đơn vị và ngưỡng thật, không đọc ảnh từ chú thích."),
  profile("dental_anatomy", "Giải phẫu răng và hệ thống nhai", "răng và bộ răng|giải phẫu răng|dental anatomy|men răng|ngà răng|xê măng", "thân/chân/cổ → mô phủ → liên quan khoang tủy và vùng quanh răng", "men với xê măng, tủy với ngà, gần với xa, răng sữa với vĩnh viễn", "So sánh vị trí/chức năng, đặc điểm nhận diện có trong chữ; không đoán số răng từ hình bị thiếu."),
  profile("occlusion", "Khớp cắn và chỉnh nha", "khớp cắn|occlusion|chỉnh nha|nắn chỉnh|cung răng", "tương quan răng/hàm → vận động/lực → chức năng và phát triển", "tương quan răng với xương, tĩnh với động, tuổi với giai đoạn tăng trưởng", "Phân tích quan hệ cùng mặt phẳng; không suy kế hoạch chỉnh nha khi thiếu hồ sơ."),
  profile("materials", "Vật liệu và phục hồi", "vật liệu|materials|composite|xi măng|phục hồi|trám răng", "cấu trúc/thành phần → tính chất → thao tác → chỉ định/giới hạn", "độ cứng với độ dai, kết dính với độ bền, tính chất phòng thí nghiệm với hiệu quả lâm sàng", "Thay điều kiện thao tác có nguồn rồi dự đoán hậu quả; giữ điều kiện thử và đơn vị."),
  profile("cariology", "Bệnh sâu răng", "sâu răng|caries|hủy khoáng|tái khoáng", "màng sinh học/cơ chất/thời gian → cân bằng khoáng → tổn thương", "yếu tố nguy cơ với đủ nguyên nhân, phát hiện lỗ sâu với đánh giá hoạt tính", "Cơ chế dự phòng và diễn tiến có điều kiện; không áp mọi tổn thương cùng một can thiệp."),
  profile("endodontics", "Nội nha", "tủy răng|tủ y răng|pulp|nội nha|chóp răng|ống tủy", "cấu trúc kín/mạch/thần kinh → đáp ứng viêm → đau; trạng thái tủy khác trạng thái quanh chóp", "đau với chẩn đoán xác định, thử cảm giác với tưới máu, tủy với quanh chóp", "Kết hợp tính chất đau và dữ kiện khám có nguồn; giữ tình trạng chóp, khả năng phục hồi, điều kiện chỉ định. Không mở rộng HTMM bằng suy đoán."),
  profile("periodontology", "Nha chu", "nha chu|periodont|viêm lợi|viêm quanh răng|bám dính|túi quanh răng", "màng bám/đáp ứng → mô bị ảnh hưởng → mất bám dính/xương → phân loại", "viêm lợi với mất mô nâng đỡ, độ sâu túi với mất bám dính, yếu tố nguy cơ với mức độ bệnh", "Phân biệt bằng chứng mô nâng đỡ với biểu hiện viêm; giữ hệ phân loại/năm của nguồn."),
  profile("prosthodontics", "Phục hình", "phục hình|prosthodont|mão răng|cầu răng|hàm giả", "nền tựa/lưu giữ/ổn định → phân bố lực → điều kiện phục hồi", "lưu giữ với nâng đỡ, vật liệu với thiết kế, cố định với tháo lắp", "So sánh nguyên tắc cơ sinh học dưới cùng điều kiện; không chọn phục hình chỉ từ tên vật liệu."),
  profile("pediatric_dental", "Nha khoa trẻ em", "răng sữa|răng trẻ em|pediatric dentistry|chưa đóng kín chóp|răng hỗn hợp", "loại răng/giai đoạn chân răng → mục tiêu bảo tồn/phát triển → giới hạn can thiệp", "răng sữa với răng vĩnh viễn non, tiêu chân sinh lý với bệnh lý", "Giữ loại răng, tuổi phát triển và tình trạng tủy; không suy xử trí chỉ từ tuổi đời."),
  profile("oral_medicine", "Bệnh học miệng", "bệnh học miệng|oral medicine|toàn thân|tổn thương miệng|ung thư", "biểu hiện tại miệng ↔ cơ chế/toàn thân; nguy cơ khác chẩn đoán", "liên quan với nhân quả, nghi ngờ với xác nhận, tổn thương tại chỗ với toàn thân", "Hỏi khả năng/giới hạn suy luận và căn cứ phân biệt; không gán bệnh toàn thân chỉ từ một tổn thương."),
  profile("oral_surgery", "Phẫu thuật miệng và hàm mặt", "hàm mặt|oral surgery|nhổ răng|răng khôn|gãy xương hàm", "giải phẫu → đường lan/chấn thương → nguy cơ → ưu tiên xử trí", "tổn thương mềm với xương, điều trị nguyên nhân với hỗ trợ, ổn định với phục hồi", "Ca dùng dấu hiệu phân biệt và mức độ nguy hiểm có trong bài; không suy phác đồ từ tên bệnh."),
  profile("implants", "Cấy ghép nha khoa", "implant|cấy ghép|tích hợp xương", "xương/mô mềm/lực → tích hợp và duy trì → biến chứng", "ổn định ban đầu với tích hợp xương, thành công cơ học với sức khỏe mô", "Phân biệt cơ chế và điều kiện tải lực theo nguồn; không tạo ngưỡng xương hay thời gian chờ."),
  profile("prevention", "Nha cộng đồng và dự phòng", "dự phòng|cộng đồng|chăm sóc răng|phòng bệnh|fluor|vệ sinh răng", "nguy cơ cá nhân/quần thể → can thiệp → kết cục và khả năng tiếp cận", "sàng lọc với chẩn đoán, giáo dục với điều trị, độ bao phủ với hiệu quả", "So sánh cấp dự phòng và cơ chế tác động; giữ bối cảnh triển khai, không khẳng định hiệu quả tuyệt đối."),
  profile("geriatric", "Nha khoa người cao tuổi", "người cao tuổi|geriatric|đa bệnh|khô miệng", "chức năng/dự trữ/đa thuốc → nguy cơ răng miệng → mục tiêu chăm sóc", "tuổi với suy yếu, khô miệng với lão hóa tất yếu", "Giữ bệnh nền/khả năng tự chăm sóc khi ảnh hưởng đáp án; không mặc định điều trị theo tuổi."),
  profile("infection_control", "Kiểm soát nhiễm khuẩn", "kiểm soát nhiễm|tiệt khuẩn|khử khuẩn|vô khuẩn|steril", "nguồn → đường truyền → hàng rào → quy trình kiểm chứng", "khử khuẩn với tiệt khuẩn, làm sạch với tiêu diệt tác nhân", "Trình tự thao tác và giới hạn từng bước; không tạo nồng độ hay thời gian không có trong nguồn."),
];

export function selectMedicalProfiles(source: string, title = ""): Profile[] {
  const text = source.normalize("NFC").toLocaleLowerCase("vi");
  const heading = title.normalize("NFC").toLocaleLowerCase("vi");
  return MEDICAL_PROFILES.map((p, index) => ({ p, index, score: p.terms.reduce((score, term) =>
    score + (heading.includes(term) ? 6 : 0) + (text.includes(term) ? 1 : 0), 0) }))
    .filter(({ score }) => score >= 2).sort((a, b) => b.score - a.score || a.index - b.index).slice(0, 3).map(({ p }) => p);
}

// Construction advice for both learning modes. Never use a profile as evidence
// or let a related document choose the specialty of the local lesson.
export function academicDistinctions(source: string, title: string) {
  const local = (title + "\n" + source).normalize("NFC").replace(/tuỷ/giu, "tủy");
  const endodontic = /(?:viêm tủy|tủy răng|quanh chóp|nội nha|thử tủy|pulpitis|periapical)/iu.test(local);
  const quantitative = /(?:mẫu số|t[iỉỷ] lệ|nguy cơ tương đối|denominator|baseline|\d\s*(?:%|°|m[gl]|kg|mm|mol|rpm|vòng|giây|phút|kpa|hz|cm))/iu.test(local);
  const field = endodontic ? MEDICAL_PROFILES.find(p => p.id === "endodontics") :
    selectMedicalProfiles(source, title)[0];
  const prompts = [
    endodontic ? "Nội nha. Xác định riêng trục chẩn đoán tủy và trục quanh chóp. Đối chiếu phát hiện với giả thuyết cạnh tranh, giữ năm và trạng thái hệ thuật ngữ của nguồn. Không biến đề xuất thành chuẩn hay suy chỉ định xử trí từ một liên hệ." :
      field ? `${field.name}. Đối chiếu ${field.relations}. Kiểm tra nhầm lẫn giữa ${field.traps}.` : "",
    quantitative ? "Khi so sánh số liệu, kiểm tra đơn vị, mức ban đầu, mẫu số, nhóm được đo và khoảng thời gian. Nếu thiếu, giới hạn phép so sánh." : "",
  ].filter(Boolean);
  return prompts.length ? "Hướng kiểm tra, không dùng làm chứng cứ. " + prompts.join(" ") : "";
}

export function medicalAssessmentContext(source: string, title = "", review = false): string {
  const profiles = selectMedicalProfiles(source, title);
  if (!profiles.length) return "Chỉ chọn quan hệ được nguồn hỗ trợ; không ép tài liệu chung thành bài lâm sàng.";
  const rules = profiles.map((p) => `${p.name}: ${p.relations}. Ngộ nhận: ${p.traps}. ${p.construction}`).join("\n");
  return `Hướng dẫn cách đánh giá, KHÔNG phải chứng cứ cho đáp án:\n${rules}
Mỗi câu có một đích kiến thức (quan hệ trong bài) và mục tiêu đánh giá (người học phải làm gì). Hai câu đổi tên/đảo chữ nhưng cùng lời giải là lặp; dùng vị trí, cơ chế, phân biệt, điều kiện, trình tự hoặc giới hạn phù hợp với bài. Không ép đủ mọi họ câu. Nhận diện cơ bản vẫn hợp lệ khi có giá trị nền tảng.
Ca giả định phải cần dữ kiện ca để trả lời; chỉ thêm dữ kiện được nguồn cho phép. Có thể dùng chung ca cho các mục tiêu độc lập, không để câu này tiết lộ đáp án câu khác. Không thêm tuổi, xét nghiệm, liều hoặc hình ảnh có thể đổi khóa. single_best phải nêu tiêu chí tốt nhất; nhiễu có thể đúng ở hoàn cảnh khác nhưng sai tiêu chí hiện tại. Giải thích phải sửa ngộ nhận, giữ điều kiện và dùng đúng thuật ngữ của giáo trình.
${review ? "Kiểm tra mục tiêu có thật trong câu, quan hệ suy luận có khác câu còn lại, ca có cần thiết, và từng lựa chọn có khóa độc lập. Nhãn family/demand không chứng minh chất lượng." : medicalCalibration(profiles.map((p) => p.id))}`;
}

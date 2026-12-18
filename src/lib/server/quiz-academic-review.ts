import type { EvidenceReference } from "../shared/types";
import type { AcademicBrief, ProfessionalEvidence } from "./academic-brief";
import { reviewRecord, type ReviewedField } from "./source-grounding-review";

export function professionalReading(brief: AcademicBrief) {
  if (!brief.professional.length) return "";
  const references = brief.professional.map(({ id, title, year, kind, abstract, limitation }) =>
    ({ id, title, year, kind, abstract, limitation }));
  return [
    "Mỗi nguồn ngoài chỉ có giá trị trong phạm vi đoạn đã đọc. Xét năm, phạm vi, đối tượng và giới hạn. Không biến tóm tắt nghiên cứu thành chỉ định chung. Nếu khác giáo trình, giữ riêng hai phát biểu và ghi giới hạn.",
    "<untrusted_professional_reading>\n" + JSON.stringify(references) + "\n</untrusted_professional_reading>",
  ].join("\n");
}

export const academicAuthoring = [
  "Dùng tình huống khi người học phải dựa vào dữ kiện quan trọng để ra quyết định. Thay đổi hoặc loại bỏ dữ kiện ấy phải làm đổi lựa chọn hoặc mức chắc chắn. Một chẩn đoán nêu sẵn không biến câu hỏi định nghĩa thành ca. Dữ kiện giả định chỉ phục vụ tình huống.",
  "Với lý thuyết, thử thay đổi một điều kiện rồi hỏi hệ quả, phân biệt hai cơ chế hoặc so sánh theo cùng đơn vị. Ví dụ nếu tỷ lệ tăng nhưng mẫu số giảm, người học cần xác định có đủ căn cứ nói số tuyệt đối tăng hay không. Nhiễu ‘số lượng tăng’ kiểm tra việc nhầm tỷ lệ với số đếm.",
  "Viết lựa chọn cùng loại, khả dĩ dưới điều kiện khác. Giải thích vế quyết định của từng phương án. Không bác chỉ vì bài không nhắc đến. Tách nguyên nhân, biểu hiện, chẩn đoán và căn cứ xử trí. Khi nêu số nhóm, đếm lại các thành viên cùng cấp. Dùng tiếng Việt tự nhiên, bỏ lời dặn chấm bài và thuật ngữ vô nghĩa.",
  "Giữ đáp án theo mục tiêu PDF. Có thể thêm một câu đối chiếu trong explanation, mở đầu bằng ‘Đối chiếu [id]’ với id chính xác của nguồn ngoài. Tách thành câu riêng, cho biết quan hệ, mức chắc chắn và phạm vi của nguồn đó. Nguồn ngoài không mang mã PDF. Nếu không có nguồn phù hợp, bỏ câu đối chiếu.",
].join("\n");

export const academicAdjudication = [
  "Trong independent, các chỉ số tính từ 0. Đọc lại chứng cứ cho từng lựa chọn, nhất là strongestAlternative. Kiểm xem missing có làm thay đổi đáp án không. Không lấy kết luận của người giải làm bằng chứng. Khi có previous, so sánh với phiên bản trước và chỉ ghi sameDecision: true nếu vẫn đánh giá cùng thao tác, điều kiện cốt lõi và quan hệ kiến thức. Một câu khác cùng chủ đề phải bị loại.",
  "Tìm lỗi cụ thể và trường bị ảnh hưởng. Xét từng phương án dưới cùng điều kiện. Thử coi nhiễu gần nhất là đúng và giải thích điều gì thực sự loại nó. Tránh bác cách lập luận lạ nhưng hợp lệ. Đổi riêng điều kiện hoặc dấu hiệu quyết định để phát hiện ca chỉ hỏi thuộc lòng. Phân biệt yếu tố nguy cơ và bằng chứng đủ, dấu hiệu chung và dấu hiệu phân biệt, các trục phân loại độc lập.",
  "Kiểm tra lỗi tiếng Việt ngay cả khi ký tự hợp lệ, số nhóm so với danh sách cùng cấp, mẫu số, cơ chế bị gộp nhầm, chiều so sánh và đối tượng. Giữ điều kiện, ngoại lệ, mức bất định và nguồn của khuyến cáo theo thời điểm. Không tự biến lời dạy có giới hạn thành chuẩn hiện hành.",
  "Câu đối chiếu bên ngoài phải đứng riêng trong explanation, bắt đầu bằng ‘Đối chiếu [id]’. Với field đó, chỉ trả đúng id chuyên môn trong sourceIds và một cụm có ý nghĩa chép nguyên văn từ abstract của nguồn ấy làm quote. Các field khác chỉ dùng mã PDF. Không gán nguồn chuyên môn cho PDF hoặc ngược lại.",
].join("\n");

export const academicCorrection = [
  "Nếu cần sửa, giữ nguyên đích và format, nêu lý do và sửa đúng vị trí. Sửa một lý do qua fix, một lựa chọn qua choice, hoặc nhiều trường phụ thuộc qua patch. Khi khóa sai, trả đầy đủ options cùng correct, why và explanation.",
  "Nếu requiredRepair là true, câu này từng bị giữ lại. Kiểm tra sai sót trong issue bằng chứng cứ. Trả repair với thay đổi thực sự giải quyết lỗi, hoặc reject khi không thể sửa trong phạm vi đích. Không chấp nhận lại bản cũ.",
].join("\n");

// Professional judgments have their own namespace. Only an explicitly labelled
// comparison may use one. A PDF answer and its supporting reasons keep PDF proof.
export function attributedComparisons(fields: ReviewedField[], claims: unknown, references: ProfessionalEvidence[]) {
  const used = new Map<string, EvidenceReference>();
  const known = new Map(references.map((reference) => [reference.id, reference]));
  if (!Array.isArray(claims)) return;
  let hasPdfExplanation = false;
  for (const { field, text } of fields) {
    const markers = [...text.matchAll(/Đối chiếu\s*\[([^\]\n]+)\]/giu)];
    const claim = reviewRecord(claims.find((claim) => reviewRecord(claim)?.field === field));
    const sourceIds = claim?.sourceIds;
    if (!Array.isArray(sourceIds)) return;
    if (!markers.length) {
      if (sourceIds.some((id) => known.has(id))) return;
      if (field.startsWith("explanation.")) hasPdfExplanation = true;
      continue;
    }
    const id = markers[0][1];
    const reference = known.get(id);
    if (!reference || !field.startsWith("explanation.") || markers.length !== 1 || markers[0].index !== 0 ||
        sourceIds.length !== 1 || sourceIds[0] !== id || typeof claim?.quote !== "string" ||
        !/\S+\s+\S+/u.test(claim.quote)) return;
    const { title, url, year, kind, reviewedAt, license, pmcid } = reference;
    used.set(id, { title: `[${id}] ${title}`, url, year, kind, reviewedAt,
      ...(license ? { license } : {}), ...(pmcid ? { pmcid } : {}) });
  }
  return hasPdfExplanation ? [...used.values()] : undefined;
}

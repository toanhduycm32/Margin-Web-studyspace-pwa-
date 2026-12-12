import { sourceLearningDemands, VIETNAMESE_STANDARD, VI_CALIBRATION } from "@/lib/shared/education";
import { selectMedicalProfiles } from "@/lib/shared/medical-context";
import type { StudyDomain, SummaryProfile } from "@/lib/shared/study-rules";
import { professionalBackground } from "./assessment-methods";

export function domainContext(domain: StudyDomain): string {
  if (domain === "general") return "Use the source's own discipline and terminology. Do not invent clinical applications.";
  const field = domain === "dental" ? "dental and oral-health" : "medical";
  return `This is ${field} learning material, not a real patient consultation. Separate foundational facts, clinical observations, interpretation and management. Keep the source's population, time course, severity, units, thresholds, uncertainty, contraindications and exceptions whenever they change the answer. A plausible clinical vignette is allowed only if every medically consequential premise is explicitly supported by the supplied pages. Do not infer a treatment or diagnosis from incomplete findings. A dated or conflicting recommendation must be identified as the PDF's teaching, not silently presented as current guidance. Never fabricate a guideline, citation, drug dose or patient detail.`;
}

export function summaryContext(domain: StudyDomain, _profile: SummaryProfile): string {
  return `${domainContext(domain)} ${VIETNAMESE_STANDARD} ${VI_CALIBRATION.summary} Check that no omitted condition inverts a clinical conclusion. Missing extracted content is not evidence of absence.`;
}
export function assessmentContext(domain: StudyDomain): string {
  return `${domainContext(domain)} ${VIETNAMESE_STANDARD} ${VI_CALIBRATION.theory} ${domain === "general" ? "" : VI_CALIBRATION.clinical} Write original questions tied to the assigned objective. Test every option independently under the exact stem. Wrong options must be false under those conditions, not simply less relevant. Reject copied self-assessment wording, disguised repetition, unsupported assumptions and artificial difficulty. An application question needs a supported reasoning bridge.`;
}
export const CALIBRATION_EXAMPLES = "Select-all: at least two defensible correct options and one false option. Select-N: required count, answer key and explanation agree. Single-best: one defensible answer under an explicit decision criterion. Do not use letter-linked options, all/none shortcuts or unnecessary negative stems. Explain the violated condition in each distractor.";

export function professionalLearningContext(kind: "quiz" | "summary", coreText: string, sourceScoped = false) {
  const source = coreText.normalize("NFC");
  const profiles = selectMedicalProfiles(source).slice(0, 2);
  const { clinical, reasoning } = sourceLearningDemands(source);
  const quantitative = /\d\s*%|chỉ số|nồng độ|tỷ lệ|tỉ lệ|denominator|index score/iu.test(source);
  const background = reasoning ? professionalBackground(source, sourceScoped)[0] : undefined;
  const method = clinical
    ? "Nối bối cảnh, cơ chế và dấu hiệu. Tách quan sát khỏi diễn giải. Giữ dấu hiệu phân biệt hai giả thuyết và nói rõ dữ kiện còn thiếu. Dấu hiệu thường gặp giúp so sánh mức độ phù hợp. Vắng dấu hiệu đó chỉ loại trừ khi nguồn thực sự cho phép. Nếu nguồn chỉ nêu dấu hiệu A chung cho hai thể, hãy hỏi cần thêm dữ kiện nào hoặc kết luận nào được hỗ trợ. Không tự ghi nhận âm tính hay phối hợp các dấu hiệu từ những ca khác nhau."
    : reasoning ? "Xác định đại lượng hoặc kết quả cần giải thích, điều kiện và bước trung gian. Ví dụ, nếu cùng một biến được đo dưới hai điều kiện khác nhau, gọi chênh lệch đó là ưu thế chung sẽ vượt chứng cứ. Giữ điều kiện khi giải thích hoặc đổi đúng điều kiện đó để người học nhận ra giới hạn."
    : "";
  const purpose = kind === "summary"
    ? "Trong mỗi đoạn, nối khái niệm với cơ chế, dấu hiệu hoặc hệ quả có trong PDF. Giữ điều kiện và ngoại lệ ngay cạnh kết luận chúng giới hạn. Tách điều tác giả mô tả khỏi điều người đọc có thể suy ra."
    : "Chọn quan hệ có giá trị học tập, xác định việc người học phải làm rồi mới viết câu. Phương án nhiễu nên mắc một lỗi có thể giải thích bằng nguồn, chẳng hạn đảo chiều tác động hoặc áp dụng đúng nguyên tắc vào sai nhóm. Dùng lý do để sửa lỗi đó.";
  const prompt = [
    "Phương pháp đọc và dạy. Chỉ vận dụng những điểm khớp với phần PDF đang học.",
    ...profiles.map(({ name, relations, traps, construction }) =>
      `${name}: ${relations}. Dễ nhầm: ${traps}.${kind === "quiz" ? ` ${construction}` : ""}`),
    method,
    background ? "Kiến thức nền để định hướng cách đọc, không phải chứng cứ cho học liệu: " + background.text : "",
    quantitative ? "Với mỗi số, đối chiếu đại lượng, đơn vị, nhóm được đo và mẫu số. Ví dụ, ‘90% số tế bào trong nhóm A thuộc loại B’ không phải ‘90% mô là tế bào B’. Nếu nguồn dùng hai thang, ghi rõ thang đo và mã hành động riêng. Khi phần giới thiệu và danh mục trong nguồn không khớp, ghi giới hạn hoặc dùng mục được liệt kê rõ, không tự hoàn chỉnh dải số." : "",
    purpose,
  ].filter(Boolean).join("\n");
  return { prompt, reasoning };
}

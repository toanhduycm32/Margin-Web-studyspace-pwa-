// Editorial notes, not copied items. The calibration/evaluation inventory lives outside runtime.
type Method = { id: string; source: string; distinction: string; misconception: string; demonstrate: string };
const methods: Record<string, Method> = {
  "pulp-pattern": {
    id: "aae-dx-2013",
    source: "https://www.aae.org/specialty/wp-content/uploads/sites/2/2017/07/endodonticdiagnosisfall2013.pdf",
    distinction: "Tách tình trạng tủy và mô quanh chóp. Đau do kích thích và thời gian đau còn lại sau khi bỏ kích thích là hai quan sát khác nhau.",
    misconception: "Gán chẩn đoán từ một triệu chứng hoặc coi thời gian mỗi cơn là thời gian đau còn lại sau thử lạnh.",
    demonstrate: "So sánh diễn biến và dữ kiện thử tủy có trong bài. Nếu thiếu dữ kiện phân biệt, chỉ kết luận về giới hạn suy luận.",
  },
  periodontal: {
    id: "efp-classification-2018",
    source: "https://www.efp.org/fileadmin/uploads/efp/Documents/Campaigns/New_Classification/Guidance_Notes/report-02b.pdf",
    distinction: "Giai đoạn mô tả mức phá hủy và độ phức tạp. Phân độ xem xét tiến triển, cần chứng cứ theo thời gian hoặc chỉ dấu gián tiếp phù hợp.",
    misconception: "Suy ra tốc độ tiến triển chỉ từ mức mất mô hiện tại.",
    demonstrate: "Chọn dữ kiện giúp phân biệt mức độ hiện tại với tiến triển theo đúng phiên bản phân loại của bài.",
  },
  "drill-rate": {
    id: "attribute-substitution-1", source: "Kiểm soát hồi quy do Margin biên soạn",
    distinction: "Tốc độ quay là biến đầu vào. Nhiệt và rung là hai đại lượng đầu ra khác nhau.",
    misconception: "Thay tốc độ bằng kích thước xoang hoặc suy chiều biến thiên của nhiệt từ chiều của rung.",
    demonstrate: "Giữ các điều kiện được nêu, xác định đúng biến thay đổi rồi giải thích từng kết quả được đo.",
  },
};
export const methodFor = (axis?: string): Method | undefined =>
  axis && Object.hasOwn(methods, axis) ? methods[axis] : undefined;

export function teachingMethod(axis?: string) {
  const method = methodFor(axis);
  return method ? [method.id, method.distinction, "Bẫy cần kiểm: " + method.misconception, "Năng lực: " + method.demonstrate].join(" ") : "";
}

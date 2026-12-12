import type { AssessmentTask } from "./assessment-work";

const methods = {
  "discriminating-item": {
    source: "https://www.nbme.org/institutions/nbme-item-writing-guide/",
    text: "Xác định quyết định người học phải tự nêu được khi che các lựa chọn. Khóa và nhiễu cùng loại, cùng mức chi tiết và cùng điều kiện. Kiểm từng phương án bằng dữ kiện quyết định. Với nhiều đáp án, mỗi mệnh đề phải xét được độc lập dưới cùng câu dẫn. Nếu hai phương án cùng đúng nhưng khác độ chi tiết, đổi tiêu chí hoặc đổi nhiễu. Đừng dùng độ dài hoặc từ tuyệt đối để lộ khóa.",
  },
  "mechanism-and-boundary": {
    source: "https://jcnde.ada.org/-/media/project/ada-organization/ada/jcnde/files/test_item_dev_guide.pdf",
    text: "Tách quan hệ thành đối tượng, điều kiện, cơ chế và hệ quả. Đưa điều kiện có thể đổi khóa vào câu dẫn. Nhiễu có thể nhầm giai đoạn, đảo chiều tác động hoặc áp dụng ngoài điều kiện. Nếu hai đoạn cung cấp hai tiền đề, dẫn cả hai. Nếu chưa đủ tiền đề, hỏi phần quan hệ đã được chứng minh. Tránh tách mỗi dòng của cùng cơ chế thành một câu hỏi lặp.",
  },
  "clinical-discrimination": {
    source: "https://www.ahrq.gov/diagnostic-safety/resources/issue-briefs/probabilistic-thinking3.html",
    text: "Xác định thời điểm của quyết định: nhận định ban đầu, diễn giải kết quả hoặc bước tiếp theo. Giữ dữ kiện có thể đổi nhận định. Ví dụ giả định: nếu hai tình huống cùng có dấu hiệu A nhưng chỉ phân biệt được nhờ B, một câu hợp lý hỏi dữ kiện cần bổ sung khi B còn thiếu. Ép chọn chẩn đoán chắc chắn trong tình huống đó làm câu thiếu căn cứ. Dùng các phương án nhiễu thuộc cùng loại quyết định.",
  },
  "endodontic-findings": {
    source: "https://www.aae.org/specialty/newsletter/endodontic-diagnosis/",
    text: "Phân riêng nhận định về tủy và quanh chóp. Bệnh sử đau, thử đáp ứng tủy, gõ/sờ và hình ảnh giải đáp các câu hỏi khác nhau. Đọc cùng điều kiện thử và dấu hiệu đối chiếu trước khi diễn giải. Dùng khung này để phát hiện tiền đề còn thiếu và giữ điều kiện, thuật ngữ theo PDF.",
  },
  "dental-application": {
    source: "https://jcnde.ada.org/-/media/project/ada-organization/ada/jcnde/files/test_item_dev_guide.pdf",
    text: "Chọn một quyết định nha khoa có liên hệ với mục tiêu, chẳng hạn phân biệt tổn thương, giải thích dấu hiệu hoặc đọc giới hạn phương pháp. Dùng dữ kiện trước quyết định rồi kiểm các lựa chọn trong cùng phạm vi. Khi PDF chỉ dạy cơ chế hoặc hình thái, hỏi ứng dụng suy ra được từ cơ chế đó.",
  },
};

export function assessmentMethods(task: Pick<AssessmentTask, "mode" | "understanding">) {
  const targets = task.understanding.targets;
  const concepts = targets.map((target) => `${target.concept} ${target.assess}`).join(" ");
  const keys: Array<keyof typeof methods> = ["discriminating-item"];
  if (task.mode === "continuity" || targets.some((target) => target.intent === "mechanism" || target.intent === "compare"))
    keys.push("mechanism-and-boundary");
  if (task.mode === "clinical") {
    keys.push("clinical-discrimination");
    if (/tủy răng|quanh chóp|thử lạnh|nội nha/iu.test(concepts)) keys.push("endodontic-findings");
    else if (/răng|nướu|nha chu|hàm/iu.test(concepts)) keys.push("dental-application");
  }
  return keys.map((id) => ({ id, ...methods[id] }));
}

// These are professional background, with named propositions and scope.
// Retrieved cases and the textbook carry separate evidentiary roles.
const professionalKnowledge = [
  { id: "periodontal-findings", relevance: /nha chu|viêm lợi|bám dính|periodont/iu,
    source: "https://www.efp.org/fileadmin/uploads/efp/Documents/Campaigns/New_Classification/Reports/Consensus_report__Workgroup_1__Chapple_et_al-2018-Journal_of_Clinical_Periodontology.pdf",
    text: "Chảy máu khi thăm khám mô tả tình trạng viêm và không tự xác lập mất bám dính. Mô nha chu đã giảm có thể có tiền sử viêm nha chu điều trị hoặc có nguyên nhân khác. Cùng quan sát chảy máu có ý nghĩa khác nhau tùy nền mô, tiền sử và diễn biến. Với câu phân biệt, giữ thông tin nền đó và phân riêng hiện trạng viêm với tiền sử mất mô." },
  { id: "caries-dimensions", relevance: /sâu răng|tổn thương men|caries/iu,
    source: "https://www.ada.org/resources/ada-library/oral-health-topics/caries-risk-assessment-and-management/",
    text: "Giai đoạn tổn thương, hoạt tính hiện tại và nguy cơ sâu răng của người bệnh là ba biến khác nhau. Bề mặt có hay chưa có lỗ, vị trí thân hay chân răng, và bộ răng sữa hay vĩnh viễn có thể đổi phạm vi áp dụng. Một mô tả độ sâu không đủ để suy hoạt tính hoặc chọn một chỉ định khi còn thiếu điều kiện." },
  { id: "iron-markers", relevance: /ferritin|thiếu máu thiếu sắt|iron deficiency/iu,
    source: "https://www.who.int/publications-detail-redirect/9789240000124",
    text: "Ferritin là một chỉ dấu dùng để đánh giá dự trữ sắt và có thể tăng trong viêm. Cùng một kết quả cần được đọc theo bối cảnh viêm và nhóm đối tượng. Giữ riêng câu hỏi về dự trữ sắt, nguyên nhân thiếu máu và cách đo. Khuyến nghị của WHO về đánh giá cá thể và theo dõi quần thể có phạm vi khác nhau." },
  { id: "glycemia-measurements", relevance: /hba1c|đường huyết|đái tháo đường|diabetes/iu,
    source: "https://diabetesjournals.org/care/article/49/Supplement_1/S27/163926/2-Diagnosis-and-Classification-of-Diabetes",
    text: "Glucose đói, glucose sau nghiệm pháp và HbA1c phản ánh các khía cạnh khác nhau của chuyển hóa glucose. Định danh xét nghiệm, thời điểm lấy mẫu và bối cảnh triệu chứng ảnh hưởng suy luận. Kết quả cần xác nhận và tình trạng tăng đường huyết rõ có biên khác nhau. Một giá trị ở một xét nghiệm không thay thế trị số hoặc điều kiện của xét nghiệm khác." },
];

export function assessmentKnowledge(task: Pick<AssessmentTask, "understanding">) {
  const evidence = task.understanding.targets.map((target) =>
    [target.sourceExcerpt, ...(target.support || []).map((span) => span.excerpt)].join(" ")).join(" ");
  return professionalBackground(evidence).slice(0, 2);
}

export function professionalBackground(source: string, sourceScoped = false) {
  const notes = professionalKnowledge.filter((note) => note.relevance.test(source));
  // Earlier operations can still resume the exact prompt bound to their saved inference.
  if (!sourceScoped) return notes;
  const periodontalPremises = /chảy máu/iu.test(source) &&
    /mất bám dính|giảm (?:mô|chiều cao) nha chu|túi (?:nha chu|quanh răng)|attachment loss|periodontal pocket/iu.test(source);
  return notes.flatMap((note) => {
    if (note.id !== "periodontal-findings") return [note];
    if (!periodontalPremises) return [];
    return [{ ...note,
      text: "Nếu thân bài mô tả cả dấu hiệu hiện tại và tình trạng mô hoặc tiền sử, lập bảng đối chiếu từng quan sát với kết luận tài liệu cho phép. Xác định hai phép đo hoặc hai mốc thời gian có mô tả cùng một tình trạng hay không. Dẫn đoạn quyết định cho từng vế. Nếu nguồn chỉ mô tả một dấu hiệu, giới hạn nhiệm vụ ở dấu hiệu đó và không bổ sung diễn biến hoặc bệnh sử từ kiến thức nền.",
    }];
  });
}

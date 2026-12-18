import { expect, it } from "vitest";
import { academicRelation, normalizeTerm, selectWitnesses } from "./academic-relations";

const gather = (text: string) => selectWitnesses([{ page: 1, text }], [{ title: "Bài học", startPage: 1, endPage: 1 }]).witnesses;

it("anchors each observation to its own numbered subsection and stops at a peer", () => {
  const source = [
    "2.1. Viêm tủy hồi phục",
    "Mô tả trong giáo trình giả định.",
    "Đau tự phát trong trường hợp thứ nhất.",
    "2.2. Viêm tuỷ không hồi phục có triệu chứng",
    "2.2.1. Bệnh sử",
    "- Đau tự phát trong trường hợp thứ hai.",
    "2.3. Nội dung khác",
    "Giới hạn chỉ áp dụng khi thay đổi điều kiện đo.",
  ].join("\n");
  const evidence = gather(source).filter(w => academicRelation(w.text).axis === "pulp-pattern");
  expect(evidence).toHaveLength(2);
  expect(evidence.some(w => /2\.1\..*thứ nhất/u.test(w.text))).toBe(true);
  expect(evidence.some(w => /2\.2\..*thứ hai/u.test(w.text))).toBe(true);
  for (const w of evidence) {
    expect(normalizeTerm(source)).toContain(normalizeTerm(w.text));
    expect(w.text).not.toMatch(/2\.1\..*2\.2\.|Nội dung khác/u);
  }
});

it("keeps a speed and vibration comparison separate from a neighbouring measurement", () => {
  const source = [
    "- Khi tốc độ tăng thì phép đo trên mũi khoan ghi nhận ít rung hơn.",
    "- Kích thước xoang được ghi bằng đơn vị mm.",
    "- Chức năng của tủy:",
    "Chức năng bảo vệ được mô tả cùng giới hạn của mô hình.",
  ].join("\n");
  const rows = gather(source);
  const drilling = rows.find(w => academicRelation(w.text).axis === "drill-rate");
  expect(drilling?.text).toContain("ít rung hơn");
  expect(drilling?.text).not.toContain("xoang");
  expect(rows.some(w => academicRelation(w.text).axis === "pulp-function")).toBe(true);
  expect(academicRelation("Tốc độ quay trung bình của thiết bị.").axis).toBeUndefined();
  expect(academicRelation("Kích thước xoang và độ rung của mũi khoan.").axis).toBeUndefined();
  const siblings = gather("1.3. Các biến đo\n- Chuyển động:\nThay đổi tốc độ làm mũi khoan rung mạnh hơn\n- Nhiệt: dùng nhiệt kế.");
  const speed = siblings.find(w => academicRelation(w.text).axis === "drill-rate");
  expect(speed?.text).toContain("mũi khoan rung");
  expect(speed?.text).not.toContain("nhiệt kế");
});

it("preserves explicit conditions and gives each represented page a chance before extra examples", () => {
  const pages = Array.from({ length: 780 }, (_, i) => ({
    page: i + 1,
    text: i < 600 ? "Áp suất tăng vì thể tích giảm.\n\nKết quả chỉ đúng khi giữ nhiệt độ.\n\nSo với mẫu chuẩn, số đo tăng."
      : "Một mẫu là một đơn vị quan sát.",
  }));
  const result = selectWitnesses(pages, [{ title: "Phương pháp", startPage: 1, endPage: 780 }]);
  expect(result.witnesses).toHaveLength(800);
  expect(new Set(result.witnesses.map(w => w.page)).size).toBe(780);
  const table = gather("Mẫu vật đầu tiên │ 12 mg\nMẫu vật thứ hai │ 41 mg");
  expect(table.map(w => w.text)).toEqual(["Mẫu vật đầu tiên │ 12 mg", "Mẫu vật thứ hai │ 41 mg"]);
  const caveat = gather("Đại lượng đo có thể giảm. Tuy nhiên mức giảm phụ thuộc điều kiện quan sát.");
  expect(caveat[0].text).toContain("Tuy nhiên");
});

it("retains a distant qualification amid dense examples and excludes answer material", () => {
  const condition = "Ngoại lệ đối với điều kiện thứ hai đã nêu.";
  const page = [
    "Đau tự phát trong viêm tủy có thể xuất hiện khi thay đổi nhiệt độ.",
    "Đau trong viêm tuỷ có thể thay đổi khi kích thích.",
    "Đau trong viêm tuỷ có thể tăng so với lần trước.",
    condition,
    "Đáp án B. Ngoại lệ trong bài tập này là một bẫy.",
    "Câu 1. Ngoại lệ đối với ca bệnh là tình huống nào.",
  ].join("\n\n");
  const found = gather(page).map(w => w.text);
  expect(found).toHaveLength(3);
  expect(found).toContain(condition);
  expect(found.join(" ")).not.toMatch(/Đáp án|Câu 1/u);
});

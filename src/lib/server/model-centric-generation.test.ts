import { expect, it, vi } from "vitest";
import { generateModelQuestions, generateModelSummary, normalizeModelQuestions, normalizeModelSummary } from "./model-centric-generation";
import { callNvidia } from "./nvidia";

vi.mock("./nvidia", () => ({ callNvidia: vi.fn() }));

const source = "Page 1\nMen phủ ngoài thân răng.\nNgà nằm dưới men và bao quanh khoang tủy.\nTủy chứa mạch máu và thần kinh.";
const item = (evidence: string, question: string) => ({ question, evidence, explanation: "Men phủ ngoài thân răng; ngà nằm sâu hơn và bao quanh khoang tủy.",
  options: [{ text: "Men phủ ngoài thân răng", correct: true, why: "Đúng theo PDF." },
    { text: "Tủy phủ ngoài thân răng", correct: false, why: "Tủy nằm sâu trong răng." },
    { text: "Ngà nằm ngoài men", correct: false, why: "Ngà nằm dưới men." },
    { text: "Men bao quanh khoang tủy", correct: false, why: "Ngà bao quanh khoang tủy." }] });

it("keeps useful Vietnamese prose without a word or heading quota and makes one summary call", async () => {
  const useful = "Men tạo lớp phủ ngoài thân răng; ngà nằm dưới men và bao quanh khoang tủy. ".repeat(20);
  vi.mocked(callNvidia).mockResolvedValueOnce(useful);
  expect(normalizeModelSummary(useful)).toBe(useful.trim());
  const result = await generateModelSummary(source, "Giải phẫu răng", 30, async () => {});
  expect(result).toBe(useful.trim());
  expect(callNvidia).toHaveBeenCalledTimes(1);
  expect(vi.mocked(callNvidia).mock.calls[0][0]).toContain("Khoảng 30 đơn vị từ là gợi ý");
});

it("keeps valid cited siblings when one generated question has unusable evidence", async () => {
  vi.mocked(callNvidia).mockReset();
  const raw = JSON.stringify({ questions: [item("E2", "Men và ngà nằm ở vị trí nào trong thân răng?"),
    item("E99", "Vị trí mô răng nào được mô tả trong PDF?"),
    item("E3", "Mô nào bao quanh khoang tủy theo PDF?")] });
  const parsed = normalizeModelQuestions(raw, source, 1, 1);
  expect(parsed.questions).toHaveLength(2);
  expect(parsed.omitted).toBe(1);
  expect(parsed.questions.every((question) => question.sourceExcerpt && question.correctOptionIds[0] === 0)).toBe(true);
  vi.mocked(callNvidia).mockResolvedValueOnce(raw);
  const generated = await generateModelQuestions(source, "Giải phẫu răng", 4, 1, 1, async () => {});
  expect(generated.questions).toHaveLength(2);
  expect(callNvidia).toHaveBeenCalledTimes(1);
});

it("keeps distinct structurally valid questions beyond the approximate prompt target", () => {
  const raw = JSON.stringify({ questions: [
    item("E1", "Men phủ vùng nào của răng?"),
    { ...item("E2", "Ngà bao quanh cấu trúc nào?"), options: [
      { text: "Khoang tủy", correct: true, why: "Ngà bao quanh khoang tủy." },
      { text: "Men răng", correct: false, why: "Men ở phía ngoài ngà." },
      { text: "Thân răng", correct: false, why: "Nguồn mô tả quan hệ với khoang tủy." },
    ] },
    { ...item("E3", "Tủy răng chứa những thành phần nào?"), options: [
      { text: "Mạch máu và thần kinh", correct: true, why: "Nguồn nêu cả hai thành phần." },
      { text: "Men và ngà", correct: false, why: "Đây là các mô khác." },
      { text: "Chỉ men răng", correct: false, why: "Tủy không phải men răng." },
    ] },
  ] });
  expect(normalizeModelQuestions(raw, source, 1, 1).questions).toHaveLength(3);
});

it("retains every valid cited source line for a question with separate claims", () => {
  const raw = JSON.stringify({ questions: [item("E1;E3", "Men phủ thân răng và tủy chứa những gì?")] });
  const question = normalizeModelQuestions(raw, source, 1, 1).questions[0];
  expect(question.sourceLocations?.[0]?.excerpt).toContain("Men phủ ngoài thân răng");
  expect(question.sourceLocations?.[0]?.excerpt).toContain("Tủy chứa mạch máu và thần kinh");
});

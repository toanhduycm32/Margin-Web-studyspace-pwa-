import { expect, it, vi } from "vitest";
import { alignQuestionStem, generateModelQuestions, generateModelSummary, modelQuizPrompt, normalizeModelQuestions, normalizeModelSummary } from "./model-centric-generation";
import { callNvidia, ModelOutputExhausted } from "./nvidia";
import { semanticTargetId } from "./semantic-understanding";
import { selectQuizPublication } from "../shared/quiz";
import type { MapRecord } from "../shared/types";

vi.mock("./nvidia", async (importOriginal) => ({ ...await importOriginal<typeof import("./nvidia")>(), callNvidia: vi.fn() }));

it("aligns a multiple-answer stem with its answer control without changing the propositions", () => {
  expect(alignQuestionStem("Điều nào mô tả đúng điều kiện hình thành?", 3))
    .toBe("Những điều nào mô tả đúng điều kiện hình thành?");
  expect(alignQuestionStem("Cách phối hợp nào phù hợp nhất?", 3))
    .toBe("Những cách phối hợp nào phù hợp?");
  expect(alignQuestionStem("Lựa chọn nào phù hợp nhất?", 1))
    .toBe("Lựa chọn nào phù hợp nhất?");
});

const source = "Page 1\nMen phủ ngoài thân răng.\nNgà nằm dưới men và bao quanh khoang tủy.\nTủy chứa mạch máu và thần kinh.";
const item = (evidence: string, question: string) => ({ question, evidence, explanation: "Men phủ ngoài thân răng; ngà nằm sâu hơn và bao quanh khoang tủy.",
  options: [{ text: "Men phủ ngoài thân răng", correct: true, why: "Đúng theo PDF." },
    { text: "Tủy phủ ngoài thân răng", correct: false, why: "Tủy nằm sâu trong răng." },
    { text: "Ngà nằm ngoài men", correct: false, why: "Ngà nằm dưới men." },
    { text: "Men bao quanh khoang tủy", correct: false, why: "Ngà bao quanh khoang tủy." }] });

it("withholds a conflicting task from one model reply while retaining a distinct sibling", () => {
  const first = item("E2", "Mô nào phủ ngoài thân răng?");
  const conflict = { ...first,
    options: first.options.map((option, index) => ({ ...option, correct: index === 2 })).reverse() };
  const sibling = { ...item("E3", "Ngà bao quanh cấu trúc nào?"), options: [
    { text: "Khoang tủy", correct: true, why: "Ngà bao quanh khoang tủy." },
    { text: "Men răng", correct: false, why: "Men răng ở phía ngoài ngà." },
    { text: "Thân răng", correct: false, why: "Đoạn nguồn chỉ khoang tủy." },
  ] };
  const raw = JSON.stringify({ questions: [first, conflict, sibling] });
  const draft = normalizeModelQuestions(raw, source, 1, 1, undefined, [], undefined, undefined, undefined, true);
  const result = selectQuizPublication([{ chunkIndex: 0, questions: draft.questions }] as MapRecord[]);
  expect(draft.conflictingStems).toBe(1);
  expect(result.questions.map((question) => question.question)).toEqual([sibling.question]);
});

it("uses the interpreted semantic map in place of duplicate lexical excerpts", () => {
  const lexical = { schema: 1 as const, clinicalOpportunity: false, cues: [{
    page: 1, kind: "relation" as const, excerpt: "Men phủ ngoài thân răng." }] };
  const semantic = { schema: 1 as const, sectionTitle: "Giải phẫu răng", startPage: 1, endPage: 1,
    targets: [{ page: 1, concept: "Men phủ thân răng", relation: "", condition: "",
      assess: "Phân biệt men với ngà" }], limitations: [] };
  const prompt = modelQuizPrompt(source, "Giải phẫu răng", 2, undefined, [], lexical, semantic);
  expect(prompt).toContain("Phân biệt men với ngà");
  expect(prompt).toContain("Dùng các đích học tập liên quan");
  expect(prompt).not.toContain("Chỉ mục hiểu tài liệu tạm thời");
  expect(prompt).not.toContain("Hiệu chuẩn lâm sàng");
  expect(modelQuizPrompt(source, "Giải phẫu răng", 2, undefined, [], lexical))
    .toContain("Chỉ mục hiểu tài liệu tạm thời");
  expect(modelQuizPrompt("Page 1\nNgười bệnh đau và sưng. Chẩn đoán phân biệt cần thử lạnh.", "Viêm tủy", 2))
    .toContain("Hiệu chuẩn lâm sàng");
});

it("links a question to an observed semantic target only when its quote is in the source", () => {
  const target = { page: 1, concept: "Men phủ ngoài thân răng", relation: "", condition: "",
    assess: "Phân biệt vị trí men và ngà", sourceExcerpt: "Men phủ ngoài\nthân răng." };
  const semantic = { schema: 1 as const, sectionTitle: "Giải phẫu răng", startPage: 1, endPage: 1,
    targets: [target], limitations: [] };
  const raw = JSON.stringify({ questions: [{ ...item("E3", "Men nằm ở đâu trong thân răng?"),
    target: semanticTargetId(target) }] });
  const linked = normalizeModelQuestions(raw, source, 1, 1, undefined, [], semantic).questions[0];
  expect(linked).toMatchObject({ objectiveId: semanticTargetId(target), knowledgeTarget: target.concept });
  expect(linked.sourceLocations?.[0]).toMatchObject({ excerpt: "Tủy chứa mạch máu và thần kinh." });
  expect(linked.sourceLocations?.[1]).toMatchObject({ excerpt: target.sourceExcerpt, role: "related" });
  expect(linked.sourceLocations).toHaveLength(2);
  expect(normalizeModelQuestions(raw, source, 1, 1, undefined, [], { ...semantic,
    targets: [{ ...target, sourceExcerpt: "Một câu không có trong PDF" }] }).questions[0].objectiveId)
    .toBeUndefined();
});

it("does not link a target when its quote occurs only on another page", () => {
  const twoPages = "Page 1\nTủy chứa mạch máu và thần kinh.\n\nPage 2\nMen phủ ngoài thân răng.";
  const target = { page: 1, concept: "Men phủ ngoài thân răng", relation: "", condition: "",
    assess: "Xác định vị trí men", sourceExcerpt: "Men phủ ngoài thân răng." };
  const semantic = { schema: 1 as const, sectionTitle: "Giải phẫu răng", startPage: 1, endPage: 2,
    targets: [target], limitations: [] };
  const raw = JSON.stringify({ questions: [{ ...item("E1", "Tủy chứa những thành phần nào?"),
    target: semanticTargetId(target) }] });
  expect(normalizeModelQuestions(raw, twoPages, 1, 2, undefined, [], semantic).questions[0].objectiveId)
    .toBeUndefined();
});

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
  expect(vi.mocked(callNvidia).mock.calls[0][2]).toBe("low");
});

it("drops visibly corrupted questions while retaining other cited questions", () => {
  const raw = JSON.stringify({ questions: [item("E2", "Men phủ phần nào của răng?"),
    { ...item("E2", "Lớp nào phủ răng?"), explanation: "Men phủ xương buồm 介绍." },
    { ...item("E2", "Việcrepositories nào phù hợp?"), explanation: "Men phủ thân răng." },
    item("E2", "fill_trám là gì?"), item("E2", "NC cầu răng là gì?")] });
  const parsed = normalizeModelQuestions(raw, source, 1, 1);
  expect(parsed.questions).toHaveLength(1);
  expect(parsed.omitted).toBe(4);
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

it("recovers complete cited questions from a truncated JSON list", () => {
  const raw = `{"questions":[${JSON.stringify(item("E2", "Men phủ phần nào của răng?"))},{"question":"câu bị cắt`;
  const parsed = normalizeModelQuestions(raw, source, 1, 1);
  expect(parsed.questions).toHaveLength(1);
  expect(parsed.recoveredStructure).toBe(true);
});

it("retains source-checked complete questions from an exhausted provider output and marks the segment partial", async () => {
  vi.mocked(callNvidia).mockReset();
  vi.mocked(callNvidia).mockRejectedValueOnce(new ModelOutputExhausted(
    `{"questions":[${JSON.stringify(item("E2", "Men phủ phần nào của răng?"))},{"question":"bị cắt`));
  const result = await generateModelQuestions(source, "Giải phẫu răng", 4, 1, 1, async () => {});
  expect(result).toMatchObject({ outputExhausted: true, recoveredStructure: true });
  expect(result.questions).toHaveLength(1);
  expect(callNvidia).toHaveBeenCalledTimes(1);
});

it("retries once with a compact prompt only when no question JSON can be read", async () => {
  vi.mocked(callNvidia).mockReset();
  vi.mocked(callNvidia).mockResolvedValueOnce("Lời giải không có JSON")
    .mockResolvedValueOnce(JSON.stringify({ questions: [item("E2", "Men phủ phần nào của răng?")] }));
  const result = await generateModelQuestions(source, "Giải phẫu răng", 6, 1, 1, async () => {});
  expect(result.questions).toHaveLength(1);
  expect(callNvidia).toHaveBeenCalledTimes(2);
  expect(vi.mocked(callNvidia).mock.calls[1][0]).toContain("Lượt trước không có câu hỏi đọc được");
});

it("retains every valid cited source line for a question with separate claims", () => {
  const raw = JSON.stringify({ questions: [item("E1;E3", "Men phủ thân răng và tủy chứa những gì?")] });
  const question = normalizeModelQuestions(raw, source, 1, 1).questions[0];
  expect(question.sourceLocations?.[0]?.excerpt).toContain("Men phủ ngoài thân răng");
  expect(question.sourceLocations?.[0]?.excerpt).toContain("Tủy chứa mạch máu và thần kinh");
});

it("attributes a clinical case only when a valid public case source was actually cited", () => {
  const caseSource = { title: "Public dental case", year: "2024", url: "https://europepmc.org/articles/PMC11226218",
    abstract: "A public case abstract", kind: "case_report" as const, license: "cc by", pmcid: "PMC11226218" };
  const raw = JSON.stringify({ questions: [{ ...item("E2", "Trong tình huống giả định, mô nào phủ ngoài thân răng?"),
    case: "Một ca nha khoa dùng để hỏi cấu tạo thân răng.", research_evidence: "R1" }] });
  const cited = normalizeModelQuestions(raw, source, 1, 1, undefined, [caseSource]).questions[0];
  expect(cited).toMatchObject({ grounding: "clinical_research", externalSources: [{
    url: caseSource.url, license: "cc by" }] });
  const uncited = normalizeModelQuestions(raw, source, 1, 1).questions[0];
  expect(uncited.grounding).toBe("pdf");
  expect(uncited.externalSources).toBeUndefined();
});

it("keeps clinical item-writing references separate from answer evidence and case grounding", () => {
  const method = { title: "JCNDE question construction", year: "2025", url: "https://jcnde.ada.org/sample#page=15",
    abstract: "A method note only", kind: "assessment_pattern" as const };
  const raw = JSON.stringify({ questions: [{ ...item("E2", "Mô nào phủ ngoài thân răng?"),
    method_evidence: "R1", research_evidence: "R1" }] });
  const question = normalizeModelQuestions(raw, source, 1, 1, undefined, [method]).questions[0];
  expect(question.grounding).toBe("pdf");
  expect(question.externalSources).toBeUndefined();
  expect(question.assessmentMethodSources).toMatchObject([{ url: method.url }]);
});

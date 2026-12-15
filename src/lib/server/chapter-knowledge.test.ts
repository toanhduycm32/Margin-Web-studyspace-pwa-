import { expect, it } from "vitest";
import { composeKnowledge, developChapters, lesson, markdownKnowledge, reconcile } from "./chapter-knowledge";
import { readSummaryReview, summaryReviewInput } from "./summary-work";

const book = (lines: string[], doc = "document-A") => developChapters("alice", doc, "a".repeat(32), {
  pageCount: lines.length, skipped: [], candidates: lines.length,
  witnesses: lines.map((text, i) => ({ page: i + 1, chapter: "Cơ chế", text })),
});
const relation = (a: string, b: string) => reconcile(book([a]).units[0], book([b], "doc2").units[0]);

it("distinguishes support, contradiction, scope, modality, terminology and edition without overwriting the first claim", () => {
  const base = "Vận tốc tăng khi nhiệt độ tăng.";
  expect(relation(base, base)).toBe("support");
  expect(relation(base, base.replace("tăng", "giảm"))).toBe("conflict");
  expect(relation(base, base.replace("nhiệt độ", "áp suất"))).toBe("scope");
  expect(relation(base, base.replace("tăng", "có thể tăng"))).toBe("certainty");
  const classif = "Viêm nha chu phân loại theo giai đoạn năm 2018.";
  expect(relation(classif, classif.replace("2018", "2024"))).toBe("edition");
  const pulp = "Viêm tủy hồi phục có thể có cơn đau do kích thích.";
  expect(relation(pulp, pulp.replace("tủy", "tuỷ"))).toBe("terminology");
  const level = "Ngưỡng áp suất là 10 kPa.";
  expect(relation(level, level.replace("10", "11"))).toBe("conflict");
});

it("preserves qualifiers in repeated context and returns to both original readings for a conflict", () => {
  const a = "Vận tốc tăng khi nhiệt độ tăng trong bình kín ở 30 °C.";
  const b = a.replace("tăng", "giảm");
  const current = book([a, b, "Đường đi thần kinh nằm giữa hai cấu trúc ở sọ."]);
  const ask = { kind: "summary" as const, text: a, startPage: 1, endPage: 1 };
  const receipt = composeKnowledge(current, [], ask);
  expect(receipt.status).toBe("review");
  expect(receipt.selected).toEqual(current.units.slice(0, 2).map(u => u.id));
  expect(receipt.prompt).toContain("30 °C");
  expect(receipt.prompt).toContain("khi nhiệt độ tăng");
  expect(receipt.prompt).toContain(b);
  expect(receipt.prompt).not.toContain("thần kinh");
  expect(receipt.prompt.length).toBeLessThanOrEqual(2400);
  expect(composeKnowledge(current, [], ask)).toEqual(receipt);
  expect(composeKnowledge(current, [], ask, 40).prompt).toBe("");
  expect(composeKnowledge(current, [], { ...ask, text: "Chủ đề khác" }).status).toBe("missing");
  expect(markdownKnowledge(current, [], "Vật lý")).toContain("[[#K-" + current.units[1].id);
});

it("does not turn a negative observation into a positive shared symptom", () => {
  const first = "Viêm tủy có hồi phục không có đau tự phát trong mô tả này.";
  const second = "Viêm tủy không hồi phục có thể đau tự phát với cơn dài.";
  const negative = book([first, second]);
  expect(lesson(negative.units[0], negative.units)).not.toContain("Dấu hiệu chung");
  const reversed = book(["Viêm tủy có hồi phục: đau tự phát không xuất hiện trong thể này.", second]);
  expect(markdownKnowledge(reversed, [], "Đối chiếu")).not.toContain("Dấu hiệu chung");
  const positive = book([first.replace("không có", "có"), second]);
  expect(lesson(positive.units[0], positive.units)).toContain("Dấu hiệu chung");
});

it("never splits a negative predicate and detects contrary effects even after a shared initial direction", () => {
  const negative = "Chất xúc tác không làm tăng năng lượng hoạt hóa.";
  const u = book([negative]).units[0];
  expect(u.link).toBeUndefined();
  expect(u.meaning).toContain(negative);
  const text = "Nhiệt độ tăng làm tăng tốc độ phản ứng.";
  const opposite = text.replace("làm tăng", "làm giảm");
  const receipt = composeKnowledge(book([text]), [book([opposite], "other")], { text, kind: "quiz", startPage: 1, endPage: 1 });
  expect(receipt.status).toBe("review");
  expect(receipt.prompt).toContain("Mâu thuẫn");
  expect(receipt.prompt).not.toContain(opposite);
});

it("keeps a missing mechanism visible to Summary review even if a fluent paragraph and the writer omit it", () => {
  const relation = "Tăng điện trở làm giảm dòng điện khi hiệu điện thế không đổi.";
  const source = "Page 1\nĐơn vị đo cường độ dòng điện là ampe.\n\n" + relation;
  const writer = { schema: 1 as const, startPage: 1, endPage: 1, sectionTitle: "Mạch điện", targets: [], limitations: [] };
  const input = summaryReviewInput(source, writer, [], [{ text: "Dòng điện đo bằng ampe.",
    sources: [{ blockId: "p1b1", page: 1 }] }], undefined, undefined, true);
  expect(input.targets).toContainEqual({ id: "reading-p1b2", relation, sources: ["p1b2"] });
  const dishonest = JSON.stringify({ blocks: [{ id: "b1", status: "supported", sourceIds: ["p1b1"] }],
    coverage: [{ id: "reading-p1b2", block: "b1" }] });
  expect(readSummaryReview(dishonest, input)).toMatchObject({ recovered: true, uncoveredTargets: 1 });
});

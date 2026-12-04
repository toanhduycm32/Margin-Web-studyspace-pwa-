import { expect, it } from "vitest";
import { normalizeSummaryWork, summaryWorkPrompt } from "./summary-work";
import { parseSemantic } from "./semantic-understanding";

it("keeps a complete cited explanation from an interrupted response and rejects missing source locations", () => {
  const section = { id: "section-1", title: "Quan hệ cấu tạo", startPage: 1, endPage: 3, source: "heading" as const };
  const source = "Page 1\nMen phủ ngoài thân răng.\n\nPage 2\nNgà bao quanh khoang tủy.\n\nPage 3\n[Excluded from learning input]";
  const understanding = parseSemantic(JSON.stringify({ targets: [{ p: 1, e: "Men phủ ngoài thân răng.",
    k: "Mô ngoài và mô quanh tủy", q: "So sánh vị trí giải phẫu", i: "compare",
    s: [{ p: 2, e: "Ngà bao quanh khoang tủy." }] }] }), { section, startPage: 1, endPage: 3, text: source });
  const prompt = summaryWorkPrompt(source, section, 100, understanding, []);
  expect(prompt).toContain("[p1b1, p2b1] Mô ngoài và mô quanh tủy");
  expect(prompt).not.toContain("[p3b1]");
  const value = { text: "Men phủ ngoài thân răng. Ngà bao quanh khoang tủy.", sources: ["p2b1", "p1b1"] };
  const raw = `{"blocks":[${JSON.stringify(value)},{"text":"Một phần ngoài nguồn.","sources":["p3b1"]},{"text":"bị cắt`;
  expect(normalizeSummaryWork(raw, source, understanding)).toEqual({ recovered: true, omitted: 1,
    blocks: [{ heading: undefined, text: value.text, sources: [{ page: 1, blockId: "p1b1" }, { page: 2, blockId: "p2b1" }] }] });
});

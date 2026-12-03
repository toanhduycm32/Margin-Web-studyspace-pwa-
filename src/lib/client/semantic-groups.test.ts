import { expect, it } from "vitest";
import { semanticGroups, semanticWorkOrder } from "./semantic-groups";
import type { TextChunk } from "./extract";

it("reuses semantic context within a lesson and dispatches independent lessons first", () => {
  const lesson = (id: number, start: number, end: number) => ({ id: `section-${id}`,
    title: `Bài ${id}`, source: "heading" as const, startPage: start, endPage: end });
  const first = lesson(1, 1, 4), second = lesson(2, 5, 6);
  const chunks: TextChunk[] = [1, 2, 3, 4, 5, 6].map((page) => ({
    startPage: page, endPage: page, text: `Page ${page}\n${"Nội dung quan hệ và điều kiện. ".repeat(8)}`,
    emptyPages: [], section: page <= 4 ? first : second,
  }));
  const { groups, byChunk } = semanticGroups(chunks);
  expect(groups.map((group) => group.chunkIndices)).toEqual([[0, 1, 2], [3], [4, 5]]);
  expect(byChunk).toEqual([0, 0, 0, 1, 2, 2]);
  expect(semanticWorkOrder(groups, byChunk)).toEqual([0, 3, 4, 1, 5, 2]);
});

it("distinguishes deliberately excluded learning pages from genuinely unreadable PDF pages", () => {
  const section = { id: "section-2", title: "Bài 1", source: "heading" as const,
    startPage: 1, endPage: 3 };
  const chunks: TextChunk[] = [{ startPage: 1, endPage: 3, section, emptyPages: [3],
    text: `Page 1\n${"Quan hệ cấu trúc. ".repeat(12)}\n\nPage 2\n[No extractable text]\n\nPage 3\n[No extractable text]` }];
  const { groups } = semanticGroups(chunks);
  expect(groups[0].text).toContain("Page 2\n[Excluded from learning input");
  expect(groups[0].text).toContain("Page 3\n[No extractable text]");
});

it("keeps dense adjacent semantic work below the proven long-tail grouping size", () => {
  const section = { id: "section-2", title: "Bài 1", source: "heading" as const,
    startPage: 1, endPage: 3 };
  const chunks: TextChunk[] = [1, 2, 3].map((page) => ({
    startPage: page, endPage: page, section, emptyPages: [],
    text: `Page ${page}\n${"Quan hệ và điều kiện. ".repeat(260)}`,
  }));
  const { groups } = semanticGroups(chunks);
  expect(groups.map((group) => group.chunkIndices)).toEqual([[0, 1], [2]]);
});

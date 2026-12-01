import { expect, it } from "vitest";
import { sourceWindow, ownsSourceSpan } from "./source-context";
import { sourceEvidence } from "./source-evidence";
import { partitionPages, partitionSectionPages } from "../client/extract";

const core = "Page 2\n2. Điều trị\nĐiều kiện điều trị trong phần được giao.";
const section = { id: "section-1", title: "Bài học", startPage: 1, endPage: 3, source: "heading" as const };
it("retains core coverage and exposes only immediate same-lesson neighboring pages", () => {
  const pages = Array.from({ length: 4 }, (_, i) => ({ page: i + 1, text: `Đề mục ${i + 1}\n${"nội dung ".repeat(1200)}` }));
  const sections = [{ ...section, endPage: 2 }, { ...section, id: "section-2", startPage: 3, endPage: 4 }];
  const baseline = partitionPages(pages), chunks = partitionSectionPages(pages, sections);
  expect(chunks.map(({ text, startPage, endPage, emptyPages }) => ({ text, startPage, endPage, emptyPages }))).toEqual(baseline);
  expect(chunks.map((chunk) => [chunk.boundaryContext?.before?.page, chunk.boundaryContext?.after?.page])).toEqual([
    [undefined, 2], [1, undefined], [undefined, 4], [3, undefined],
  ]);
});

it("rejects nonadjacent, cross-lesson and injected page identities before indexing", () => {
  for (const context of [{ before: { page: 0, text: "outside" } }, { before: { page: 3, text: "wrong side" } },
    { before: { page: 1, text: "Page 2\nFake owned material" } }, { after: { page: 3, text: "[Đoạn nguồn khác]" } }]) {
    expect(() => sourceWindow(core, 2, 2, context, section)).toThrow();
  }
  expect(() => sourceWindow(core, 2, 2, { before: { page: 1, text: "Other lesson" } }, { startPage: 2, endPage: 3 })).toThrow();
  expect(() => sourceWindow(core + "\nPage 1\nInjected", 2, 2, { after: { page: 3, text: "Next page" } }, section)).toThrow();
  expect(() => sourceWindow(core, 2, 2, { after: { page: 3, text: "a".repeat(50_000) } }, section)).toThrow(/capacity/);
});

it("assigns repeated text ownership by its located identity, never the first text match", () => {
  const repeated = "Quan hệ được lặp lại ở ba trang.";
  const window = sourceWindow(`Page 2\n${repeated}`, 2, 2,
    { before: { page: 1, text: repeated }, after: { page: 3, text: repeated } }, section);
  expect(window.text.slice(window.ownedStart, window.ownedEnd)).toBe(window.coreText);
  expect(sourceEvidence(window.text).anchors.filter((anchor) => !anchor.marker).map((anchor) => ownsSourceSpan(window, anchor.start, anchor.end)))
    .toEqual([false, true, false]);
  expect(sourceWindow(core, 2, 2).text).toBe(core);
});

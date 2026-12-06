import { expect, it } from "vitest";
import { NEMOTRON_COMPACT_PLAN, NEMOTRON_LEARNING_PLAN, NEMOTRON_PROFESSIONAL_PLAN, type NemotronLearningPlan } from "../shared/limits";
import { learningSource, summaryBoundaryContext } from "./learning-source";

it("keeps an obvious page continuation in one source window for either learning output", () => {
  const section = { id: "section-1", title: "Một cơ chế liên tục", startPage: 1, endPage: 2, source: "heading" as const };
  const first = "Mô tả bối cảnh đang được giải thích trong bài. ".repeat(280) + "Bước này dẫn tới";
  const second = "cùng một hệ quả trong điều kiện thí nghiệm. ".repeat(68);
  const pages = [{ page: 1, text: first }, { page: 2, text: second }];
  const joined = learningSource(pages, pages, [section]);
  expect(joined.coverage.map(({ startPage, endPage }) => [startPage, endPage])).toEqual([[1, 2]]);
  const independent = [{ page: 1, text: first + "." }, pages[1]];
  expect(learningSource(independent, independent, [section]).coverage
    .map(({ startPage, endPage }) => [startPage, endPage])).toEqual([[1, 1], [2, 2]]);
});

it("supplies a split continuation as support while preserving the two owned ranges", () => {
  const section = { id: "section-1", title: "Điều kiện áp dụng", startPage: 1, endPage: 2, source: "heading" as const };
  const pages = [{ page: 1, text: "Bối cảnh của phép đo. ".repeat(510) + "Phép đo chỉ dùng" },
    { page: 2, text: "khi mẫu còn kín. " + "Phần kế tiếp có ghi chú riêng. ".repeat(400) }];
  const { coverage } = learningSource(pages, pages, [section]);
  expect(coverage.map(({ startPage, endPage }) => [startPage, endPage])).toEqual([[1, 1], [2, 2]]);
  expect(summaryBoundaryContext(coverage, 0)?.after).toMatchObject({ page: 2, text: expect.stringContaining("khi mẫu còn kín") });
  expect(summaryBoundaryContext(coverage, 1)?.before).toMatchObject({ page: 1, text: expect.stringContaining("Phép đo chỉ dùng") });
});

it("splits dense professional work while keeping the saved baseline and V2 layouts", () => {
  const section = { id: "lesson", title: "Phản ứng viêm", startPage: 1, endPage: 4, source: "heading" as const };
  const text = "Cơ chế dùng hai bước: kích hoạt chất trung gian dẫn đến đáp ứng ở mô. ".repeat(60);
  const pages = [1, 2, 3, 4].map((page) => ({ page, text }));
  const ranges = (plan: NemotronLearningPlan, kind: "quiz" | "summary") =>
    learningSource(pages, pages, [section], plan, kind).coverage.map(({ startPage, endPage }) => [startPage, endPage]);
  expect(ranges(NEMOTRON_PROFESSIONAL_PLAN, "summary")).toEqual([[1, 2], [3, 4]]);
  expect(ranges(NEMOTRON_PROFESSIONAL_PLAN, "quiz")).toEqual([[1, 4]]);
  expect(ranges(NEMOTRON_LEARNING_PLAN, "summary")).toEqual([[1, 4]]);
  expect(ranges(NEMOTRON_COMPACT_PLAN, "summary")).toEqual([[1, 2], [3, 4]]);
  expect(ranges(NEMOTRON_COMPACT_PLAN, "quiz")).toEqual([[1, 2], [3, 4]]);
});

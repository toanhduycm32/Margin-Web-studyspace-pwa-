import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { BOUNDED_QUIZ_PROFILE, NEMOTRON_QUIZ_COVERAGE_PLAN } from "../shared/limits";
import { allocateQuizBudget, quizBudgetOperationId, quizBudgetOperationIdentity, quizBudgetSourceIdentity,
  type QuizBudgetInput } from "../shared/quiz-budget";
import type { DocumentSection, QuizStudyGuide } from "../shared/types";
import { learningSource, summaryBoundaryContext } from "./learning-source";
import { createQuizBudgetInput } from "./quiz-budget-source";

const sourceHash = "a".repeat(64);
const ranges = (count: number): QuizBudgetInput["ranges"] => Array.from({ length: count }, (_, index) => ({
  startPage: index + 1, endPage: index + 1, sectionIndex: 0, sourceHash,
  emptyPages: [], excluded: false, educationalSignals: [`concept ${index + 1}`], clinicalSignals: 0,
}));
const section = (endPage: number, title = "Clinical relationships"): DocumentSection => ({
  id: "clinical", title, startPage: 1, endPage, source: "heading", role: "instruction",
});

describe("bounded document quiz allocation", () => {
  it("enforces the cap while preserving a small section, and ignores exact repeated instructional signals", () => {
    const inputRanges = ranges(401);
    inputRanges[400].sectionIndex = 1;
    const budget = allocateQuizBudget({ pageCount: 401, book: true, sections: [section(400),
      { ...section(401, "Prevention"), id: "prevention", startPage: 401 }], ranges: inputRanges });
    expect(budget.minimum).toBe(50);
    expect(budget.total).toBe(300);
    expect(budget.limits.at(-1)).toBe(1);
    const repeated = ranges(100).map((range) => ({ ...range, educationalSignals: ["one relationship"] }));
    expect(allocateQuizBudget({ pageCount: 100, book: true, sections: [section(100)], ranges: repeated }))
      .toMatchObject({ minimum: 50, total: 1 });
  });

  it("rejects interval inflation, invalid source commitments and hidden excluded allocations", () => {
    const input = { pageCount: 2, book: false, sections: [section(2)], ranges: ranges(2) };
    expect(() => allocateQuizBudget({ ...input, ranges: [input.ranges[0], { ...input.ranges[1], startPage: 1 }] })).toThrow();
    expect(() => allocateQuizBudget({ ...input, ranges: [{ ...input.ranges[0], sourceHash: "a" }, input.ranges[1]] })).toThrow();
    expect(() => allocateQuizBudget({ ...input, ranges: [{ ...input.ranges[0], excluded: true }, input.ranges[1]] })).toThrow();
  });

  it("uses the exact boundary and study guide in a short chapter's browser-to-server commitment", async () => {
    const pages = Array.from({ length: 10 }, (_, index) => ({ page: index + 1,
      text: `Triệu chứng số ${index + 1} chỉ xuất hiện khi mẫu thật được giữ kín trong phòng kín. `.repeat(42) }));
    const sections = [section(10, "Chapter 7 Pulp pathology")];
    const guides = new Map<string, QuizStudyGuide>([["clinical", { objectives: ["Compare the findings"], patterns: ["interpret_case"] }]]);
    const { coverage } = learningSource(pages, pages, sections, NEMOTRON_QUIZ_COVERAGE_PLAN, "quiz", BOUNDED_QUIZ_PROFILE);
    const manifest = await createQuizBudgetInput(pages, coverage, sections, guides);
    const identity = quizBudgetSourceIdentity(coverage[0].text, summaryBoundaryContext(coverage, 0, true), guides.get("clinical"));
    expect(manifest.ranges[0].sourceHash).toBe(createHash("sha256").update(identity).digest("hex"));
    const withoutGuide = await createQuizBudgetInput(pages, coverage, sections);
    expect(withoutGuide.ranges[0].sourceHash).not.toBe(manifest.ranges[0].sourceHash);
    const budget = allocateQuizBudget(manifest);
    expect(budget.book).toBe(false);
    expect(budget.total).toBeGreaterThan(0);
    expect(budget.total).toBeLessThan(50);
    const operation = quizBudgetOperationIdentity("nonce", "document-id", "source-md5", budget);
    const browserDigest = Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(operation))).toString("hex");
    expect(quizBudgetOperationId(browserDigest)).toBe(quizBudgetOperationId(createHash("sha256").update(operation).digest("hex")));
    expect(quizBudgetOperationId(browserDigest)).toMatch(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u);
  });

  it.each([300, 500, 1_000])("keeps complete source intervals for a dense %i-page book", async (pageCount) => {
    const repeated = "Phương pháp này chỉ áp dụng khi mẫu được giữ kín và kết quả đã được hiệu chuẩn đúng quy trình. ";
    const pages = Array.from({ length: pageCount }, (_, index) => ({ page: index + 1,
      text: `Yếu tố số ${index + 1} làm thay đổi điều kiện xác định phạm vi của từng phép đo.\n\n${repeated.repeat(70)}` }));
    const sections = Array.from({ length: 5 }, (_, index): DocumentSection => ({ ...section((index + 1) * pageCount / 5,
      `Chapter ${index + 1} Measurements`), id: `chapter-${index + 1}`, startPage: index * pageCount / 5 + 1 }));
    const { coverage } = learningSource(pages, pages, sections, NEMOTRON_QUIZ_COVERAGE_PLAN, "quiz", BOUNDED_QUIZ_PROFILE);
    const budget = allocateQuizBudget(await createQuizBudgetInput(pages, coverage, sections));
    expect(coverage.length).toBeGreaterThan(160);
    expect(coverage[0].startPage).toBe(1);
    expect(coverage.at(-1)?.endPage).toBe(pageCount);
    expect(coverage.every(({ text }) => text.length < 9_000)).toBe(true);
    expect(budget.total).toBeGreaterThanOrEqual(50);
    expect(budget.total).toBeLessThanOrEqual(300);
    expect(budget.limits.every((value) => value <= 6)).toBe(true);
  });
});

it("reserves new decisions ahead of repeated introductions and gives comparable room to clinical work", () => {
  const parts = ranges(4).map((range, i) => ({ ...range, clinicalSignals: i ? 3 : 0, educationalSignals:
    Array.from({ length: 12 }, (_, j) => i ? "d:" + (j % 2 ? "contrast" : "objective") + ":" + i + "-" + j : "t:label-" + j) }));
  const source = { pageCount: 4, book: false, sections: [section(4)], ranges: parts };
  const ordinary = allocateQuizBudget(source);
  const plan = allocateQuizBudget(source, true);
  expect(ordinary.academic).toBeUndefined();
  expect(plan.limits[0]).toBeLessThan(plan.limits[1]);
  expect(plan.academic?.clinicalTargets[0]).toBe(0);
  expect(plan.academic?.clinicalTargets.reduce((a,b) => a+b, 0)).toBe(Math.round(plan.total / 2));
  expect(plan.academic?.clinicalTargets.every((n, i) => n < plan.limits[i])).toBe(true);
  expect(allocateQuizBudget({ ...source, ranges: parts.map(p => ({ ...p, clinicalSignals: 0 })) }, true)
    .academic?.clinicalTargets).toEqual([0, 0, 0, 0]);
});

it("accounts for unscheduled essential ranges when the book ceiling is saturated", () => {
  const book = { pageCount: 310, book: true, sections: [section(310)], ranges: ranges(310).map((part,i) => ({
    ...part, educationalSignals: ["d:objective:" + i],
  })) };
  const budget = allocateQuizBudget(book, true);
  expect(budget.total).toBe(300);
  expect(budget.minimum).toBe(50);
  expect(budget.academic?.uncoveredRanges).toHaveLength(10);
});

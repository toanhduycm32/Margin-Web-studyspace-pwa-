import { readFile, writeFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { extractTextPages, partitionSectionPages } from "./extract";
import { documentSections, sectionLearningText } from "./structure";
import { conflictingAgeLines } from "../server/source-conflicts";
import { learningSource } from "./learning-source";
import { indexDocumentSource } from "../shared/document-source";

describe.skipIf(!process.env.MARGIN_BOOK_PATH)("genuine Vietnamese dentistry textbook", () => {
  it("extracts all 222 pages and the 11 real lessons without splitting accented syllables", async () => {
    const pdf = await getDocument({ data: new Uint8Array(await readFile(process.env.MARGIN_BOOK_PATH!)), useSystemFonts: true }).promise;
    try {
      const pages = await extractTextPages(pdf, () => {});
      const sections = await documentSections(pdf, pages);
      const learningPages = sectionLearningText(pages, sections);
      const chunks = partitionSectionPages(learningPages, sections);
      expect(pages).toHaveLength(222);
      expect(chunks).toHaveLength(66);
      const lessons = sections.filter((section) => section.role === "instruction");
      expect(lessons.map((section) => section.startPage)).toEqual([9, 27, 34, 85, 131, 141, 159, 169, 183, 202, 210]);
      expect(pages[8].text).toContain("BÀI 1");
      expect(pages[8].text).not.toContain("b ệ nh");
      expect(pages[8].text).toContain("Giữa thân răng");
      expect(pages[9].text).not.toContain("nhi ều");
      expect(pages[59].text).not.toContain("bi ểu");
      expect(pages[116].text).not.toContain("chi ều");
      expect(learningPages.slice(0, 8).every((page) => !page.text)).toBe(true);
      const disputedAges = chunks.flatMap((chunk) => conflictingAgeLines(chunk.text));
      expect(disputedAges).toHaveLength(2);
      const plan = learningSource(pages, learningPages, sections);
      const coverage = plan.coverage;
      expect(coverage.flatMap((range) => indexDocumentSource(range.text).map((page) => page.page)))
        .toEqual(Array.from({ length: 222 }, (_, index) => index + 1));
      expect(coverage.length).toBeLessThan(chunks.length);
      expect(coverage.flatMap((group) => group.emptyPages)).toEqual([]);
      if (process.env.MARGIN_BOOK_OUTPUT) await writeFile(process.env.MARGIN_BOOK_OUTPUT,
        JSON.stringify({ pages, sections, learningPages, chunks, assessment: {
          semanticGroups: plan.groups.length, coverage: coverage.length,
          excluded: pages.filter((page) => page.text.trim() && !learningPages[page.page - 1].text.trim()).length,
          unreadable: coverage.flatMap((range) => range.emptyPages).length,
        } }, null, 2));
      console.info("book_extraction", { pages: pages.length, lessons: lessons.length, chunks: chunks.length,
        semanticGroups: plan.groups.length, assessmentCoverage: coverage.length,
        characters: learningPages.reduce((sum, page) => sum + page.text.length, 0),
        lessonTitles: lessons.map((section) => section.title) });
    } finally { await pdf.destroy(); }
  }, 120_000);
});

// TESTING.md T03/T09 · Each private fixture has its own availability gate.
describe("offline Reader assessment scope", () => {
  for (const [count, path] of [[222, process.env.MARGIN_BOOK_PATH], [10, process.env.MARGIN_CHAPTER_PATH]] as const)
    it.skipIf(!path)(`reconstructs ${count} pages and the exact academic budget across resume without inference`, async () => {
    const { academicWitnesses, prepareStudySource } = await import("./learning-source");
    const { createQuizBudgetInput } = await import("./quiz-budget-source");
    const { allocateQuizBudget } = await import("../shared/quiz-budget");
    const { NEMOTRON_COMPACT_PLAN, NEMOTRON_QUIZ_COVERAGE_PLAN, BOUNDED_QUIZ_PROFILE } = await import("../shared/limits");
    const pdf = await getDocument({ data: new Uint8Array(await readFile(path!)), useSystemFonts: true }).promise;
    try {
      const extracted = await extractTextPages(pdf, () => {});
      const options = { kind: "quiz", executionPlan: NEMOTRON_QUIZ_COVERAGE_PLAN,
        quizProfile: BOUNDED_QUIZ_PROFILE, sourceFormat: "layout-v2" } as const;
      const source = await prepareStudySource(pdf, extracted, options);
      const selection = academicWitnesses(source);
      const summary = await prepareStudySource(pdf, extracted, { kind: "summary",
        sourceFormat: "layout-v2", executionPlan: NEMOTRON_COMPACT_PLAN });
      expect(JSON.stringify(academicWitnesses(summary)) === JSON.stringify(selection)).toBe(true);
      const budgetInput = (s: typeof source) => createQuizBudgetInput(s.pages, s.semanticPlan.coverage, s.sections, s.materials?.guides, true);
      const initial = await budgetInput(source);
      const budget = allocateQuizBudget(initial, true);
      const reopened = await prepareStudySource(pdf, extracted, { ...options, quizBudget: budget });
      const plannedClinical = budget.academic!.clinicalTargets.reduce((a, b) => a + b, 0);
      expect(allocateQuizBudget(await budgetInput(reopened), true)).toEqual(budget);
      expect(budget.pageCount).toBe(count);
      expect(budget.book).toBe(count === 222);
      expect(budget.total).toBeGreaterThanOrEqual(count === 222 ? 100 : 1);
      expect(budget.total).toBeLessThanOrEqual(count === 222 ? 300 : 49);
      expect(budget.limits.every((n, i) => n >= budget.academic!.clinicalTargets[i])).toBe(true);
      expect(budget.academic!.uncoveredRanges).toEqual([]);
      const selected = budget.ranges.filter((_, i) => budget.limits[i]);
      const teaching = source.sections.filter(s => s.role !== "front_matter");
      expect(new Set(selected.map(r => r.sectionIndex)).size).toBe(teaching.length);
      const matched = source.semanticPlan.coverage.filter((r, i) => budget.limits[i] &&
        selection.witnesses.some(w => w.page >= r.startPage && w.page <= r.endPage &&
          r.text.replace(/\s+/gu, " ").includes(w.text.replace(/\s+/gu, " "))));
      console.info("offline_budget", { count, witnesses: selection.witnesses.length, ranges: budget.ranges.length,
        selected: selected.length, matched: matched.length, total: budget.total, plannedClinical, sections: teaching.length,
        perRange: count === 10 ? budget.limits : [] });
      expect(matched).toHaveLength(selected.length);
    } finally { await pdf.destroy(); }
  }, 120_000);
});

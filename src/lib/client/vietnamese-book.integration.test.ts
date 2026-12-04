import { readFile, writeFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { extractTextPages, partitionSectionPages } from "./extract";
import { documentSections, sectionLearningText } from "./structure";
import { conflictingAgeLines } from "../server/source-conflicts";
import { assessmentSource } from "./assessment-source";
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
      const plan = assessmentSource(pages, learningPages, sections);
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

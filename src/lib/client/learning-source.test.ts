import { expect, it } from "vitest";
import { ADAPTIVE_QUIZ_PROFILE, NEMOTRON_COMPACT_PLAN, NEMOTRON_LEARNING_PLAN, NEMOTRON_PROFESSIONAL_PLAN, NEMOTRON_QUIZ_COVERAGE_PLAN, NEMOTRON_QUIZ_REPAIR_PLAN, type NemotronLearningPlan } from "../shared/limits";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { BOUNDED_QUIZ_PROFILE } from "../shared/limits";
import { learningSource, prepareStudySource, summaryBoundaryContext } from "./learning-source";
import { quizStudyMaterials } from "./structure";
import { indexDocumentSource } from "../shared/document-source";
import { sourceWindow } from "../shared/source-context";

it("sends recovered instruction, but no answers or bibliography, to Summary, V6 and bounded Quiz", async () => {
  const pdf = { getOutline: async () => [{ title: "Measurements", dest: [0] }] } as unknown as PDFDocumentProxy;
  const pages = [
    "CHAPTER 1. MEASUREMENT\nOBJECTIVES\n1. Compare two measurement scales.\nThe scales have different units.",
    "EXERCISES\n1. Which choice could work?\nA. Unsupported choice\nANSWER KEY\nHidden solution",
    "LESSON CONTENT\nStudy the calibration curve before measuring.\nREFERENCES\nHidden reference",
    "CHAPTER 2. PRECISION\nThe second instrument has greater precision when calibrated.",
  ].map((text, index) => ({ page: index + 1, text }));
  const profiles = [
    { kind: "summary", executionPlan: NEMOTRON_COMPACT_PLAN },
    { kind: "quiz", executionPlan: NEMOTRON_QUIZ_COVERAGE_PLAN },
    { kind: "quiz", executionPlan: NEMOTRON_QUIZ_COVERAGE_PLAN, quizProfile: BOUNDED_QUIZ_PROFILE },
  ] as const;
  for (const profile of profiles) {
    const { semanticPlan, sections } = await prepareStudySource(pdf, pages, { ...profile, sourceFormat: "layout-v2" });
    const body = semanticPlan.groups.map(({ text }) => text).join("\n");
    expect(sections.map((section) => section.startPage)).toEqual([1, 4]);
    expect(body).toContain("Study the calibration curve");
    expect(body).toContain("greater precision");
    expect(body).not.toMatch(/Unsupported choice|Hidden|EXERCISES/u);
    expect(body.includes("Compare two measurement scales")).toBe(profile.kind === "summary");
  }
  const legacy = await prepareStudySource(pdf, pages, profiles[1]);
  expect(legacy.sections).toHaveLength(1);
  expect(legacy.semanticPlan.coverage.map(({ text }) => text).join("\n")).not.toContain("greater precision");
});

it("uses the original table layout for an existing checkpoint only", async () => {
  const pdf = { getOutline: async () => null } as unknown as PDFDocumentProxy;
  const pages = [{ page: 1, text: "Bảng 1\nMẫu thứ nhất │ 12 mg\nMẫu thứ hai │ 45 mg",
    legacyText: "Bảng 1\nMẫu thứ nhất\nMẫu thứ hai\n12 mg\n45 mg" }];
  const profile = { kind: "quiz", executionPlan: NEMOTRON_QUIZ_COVERAGE_PLAN } as const;
  const old = await prepareStudySource(pdf, pages, profile);
  const current = await prepareStudySource(pdf, pages, { ...profile, sourceFormat: "layout-v2" });
  expect(old.semanticPlan.coverage[0].text).toBe("Page 1\n" + pages[0].legacyText);
  expect(current.semanticPlan.coverage[0].text).toBe("Page 1\n" + pages[0].text);
});

it("expands routine windows for an opted-in Quiz and preserves old and complex ranges", () => {
  const section = { id: "section-1", title: "Bài học", startPage: 1, endPage: 4, source: "heading" as const };
  const routine = "Mô tả cấu trúc và tên của từng thành phần trong bài. ".repeat(42);
  const complex = "Cơ chế kích hoạt tác nhân dẫn đến thay đổi tại mô. ".repeat(42);
  const pages = [routine, routine, complex, "Câu hỏi ôn tập."].map((text, index) => ({ page: index + 1, text }));
  const teaching = [...pages.slice(0, 3), { page: 4, text: "" }];
  const ranges = (profile?: typeof ADAPTIVE_QUIZ_PROFILE) =>
    learningSource(pages, teaching, [section], NEMOTRON_QUIZ_COVERAGE_PLAN, "quiz", profile).coverage
      .map(({ startPage, endPage, excluded }) => [startPage, endPage, excluded]);
  expect(ranges()).toEqual([[1, 1, false], [2, 2, false], [3, 3, false], [4, 4, true]]);
  expect(ranges(ADAPTIVE_QUIZ_PROFILE)).toEqual([[1, 2, false], [3, 3, false], [4, 4, true]]);
});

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

it("uses smaller owned quiz ranges without hiding the neighboring list continuation or admitting exercises", () => {
  const section = { id: "section-1", title: "Dấu hiệu chuyên ngành", startPage: 1, endPage: 4, source: "heading" as const };
  const paragraph = "Dữ kiện so sánh giữa các trường hợp được ghi trong phần này. ".repeat(31);
  const original = [
    { page: 1, text: paragraph },
    { page: 2, text: "Phân loại theo dấu hiệu\n" + paragraph },
    { page: 3, text: "- Dấu hiệu hỗ trợ phân biệt.\n" + paragraph },
    { page: 4, text: "TỰ LƯỢNG GIÁ\nCâu hỏi ôn tập." },
  ];
  const learning = [...original.slice(0, 3), { page: 4, text: "" }];
  const { coverage } = learningSource(original, learning, [section], NEMOTRON_QUIZ_COVERAGE_PLAN, "quiz");
  expect(coverage.map(({ startPage, endPage, excluded }) => [startPage, endPage, excluded]))
    .toEqual([[1, 1, false], [2, 2, false], [3, 3, false], [4, 4, true]]);
  expect(summaryBoundaryContext(coverage, 1, true)?.after).toMatchObject({ page: 3, text: expect.stringContaining("Dấu hiệu hỗ trợ") });
  expect(summaryBoundaryContext(coverage, 1)?.after).toBeUndefined();
  expect(summaryBoundaryContext(coverage, 2, true)?.after).toBeUndefined();
  expect(learningSource(original, learning, [section], NEMOTRON_QUIZ_REPAIR_PLAN, "quiz").coverage)
    .toMatchObject([{ startPage: 1, endPage: 4 }]);
});

it("keeps a source paragraph boundary after opening learning objectives are removed", () => {
  const section = { id: "section-1", title: "Cấu tạo tủy", startPage: 1, endPage: 2, source: "heading" as const };
  const pages = [{ page: 1, text: "BÀI 7\nTác giả của chương\nMỤC TIÊU\n1. Mô tả cấu tạo\nMô tủy có mạch máu và thần kinh." },
    { page: 2, text: "Nguyên nhân\nNhiễm khuẩn có thể ảnh hưởng đến tủy." }];
  const teaching = quizStudyMaterials(pages, [section]).pages;
  const [{ text }] = learningSource(pages, teaching, [section], NEMOTRON_QUIZ_COVERAGE_PLAN, "quiz").coverage;
  const blocks = indexDocumentSource(text)[0].blocks;
  expect(blocks.map((block) => block.text)).toContain("Mô tủy có mạch máu và thần kinh.");
  expect(blocks.some((block) => block.text.includes("Tác giả của chương\nMô tủy"))).toBe(false);
  const context = sourceWindow("Page 2\nNhiễm khuẩn có thể ảnh hưởng đến tủy.", 2, 2, { before: teaching[0] }, section, true);
  expect(indexDocumentSource(context.text)[0].blocks).toEqual(blocks);
});

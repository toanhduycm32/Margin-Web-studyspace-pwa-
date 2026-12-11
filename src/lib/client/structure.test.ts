import { describe, expect, it } from "vitest";
import { detectHeadingSections, documentSections, quizStudyMaterials, sectionLearningText } from "./structure";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { partitionSectionPages } from "./extract";

describe("source structure and processing segments", () => {
  it("preserves different chapters on consecutive pages", () => {
    const pages = ["Gradient Descent", "Learning Rate and Evidence", "Generalization"]
      .map((title, index) => ({ page: index + 1, text: `Chapter ${index + 1} ${title}\nSource content.` }));
    expect(detectHeadingSections(pages).map((section) => [section.startPage, section.endPage]))
      .toEqual([[1, 1], [2, 2], [3, 3]]);
  });
  it("uses numeric PDF bookmarks including page zero", async () => {
    const pdf = { getOutline: async () => [{ title: "Foundations", dest: [0] }, { title: "Practice", dest: [1] }] } as unknown as PDFDocumentProxy;
    const sections = await documentSections(pdf, [{ page: 1, text: "Intro" }, { page: 2, text: "Exercises" }]);
    expect(sections.map((section) => section.title)).toEqual(["Foundations", "Practice"]);
    expect(sections.every((section) => section.source === "outline")).toBe(true);
  });
  it("uses observed chapter headings and keeps complete page coverage", () => {
    const pages = [
      { page: 1, text: "Preface\nThis work introduces optimization." },
      { page: 2, text: "Chapter 1 Introduction\nDefinitions and motivation." },
      { page: 3, text: "The first chapter continues." },
      { page: 4, text: "Chapter 2 Methods\nGradient descent updates parameters." },
      { page: 5, text: "This chapter gives the convergence conditions." },
    ];
    const sections = detectHeadingSections(pages);
    expect(sections).toHaveLength(3);
    expect(sections[0].source).toBe("inferred");
    expect(sections[1].title).toBe("Chapter 1 Introduction");
    expect(sections[2].title).toBe("Chapter 2 Methods");
    const chunks = partitionSectionPages(pages, sections);
    expect(chunks.map((chunk) => [chunk.startPage, chunk.endPage])).toEqual([[1, 1], [2, 3], [4, 5]]);
    expect(chunks.map((chunk) => chunk.section?.id)).toEqual(["section-1", "section-2", "section-3"]);
  });
  it("excludes a textbook's cover and delayed contents page before its first real lesson", () => {
    const pages = ["TRƯỜNG ĐẠI HỌC\nRĂNG HÀM MẶT", "BAN BIÊN SOẠN\nDanh sách tác giả",
      "LỜI GIỚI THIỆU\nGiới thiệu sách.", "LỜI NÓI ĐẦU\nLời nói đầu.",
      "MỤC LỤC\nBÀI 1: RĂNG ........ 1\nBÀI 2: LỢI ........ 12", "BÀI 1\nRĂNG VÀ BỘ RĂNG\nNội dung học tập."].map((text, index) => ({ page: index + 1, text }));
    const sections = detectHeadingSections(pages);
    expect(sections[0]).toMatchObject({ startPage: 1, endPage: 5, role: "front_matter" });
    expect(sections[1]).toMatchObject({ startPage: 6, role: "instruction" });
    expect(sectionLearningText(pages, sections).slice(0, 5).every((page) => page.text === "")).toBe(true);
  });

  it("separates explicit goals and abstract exercise patterns while preserving teaching before both exercise sections", () => {
    const pages = [
      { page: 1, text: "BÀI 1. CHỈ SỐ NHA CHU\nTác giả chương\nMỤC TIÊU\nSau khi học xong có thể:\n1. Mô tả chỉ số\n2. Phân biệt\ncác tiêu chí liên quan\nMô nha chu và các dấu hiệu khám.\nTỰ LƯỢNG GIÁ\nCâu 1. Phân biệt những dấu hiệu nào?\nA. Gợi ý riêng thứ nhất" },
      { page: 2, text: "B. Gợi ý riêng thứ hai\nCâu 2. Bệnh nhân chưa có kết quả thăm khám, cần đánh giá gì?\nA. Cách thứ ba\nTÀI LIỆU THAM KHẢO\nCâu 3. So sánh hai cơ chế." },
      { page: 3, text: "Chapter 2 Materials\nLearning objectives\n1. Compare the two mechanisms.\nThe teaching section resumes here.\nREVIEW QUESTIONS\n1. Which mechanisms are distinct?\nA. Do not expose this example." },
    ];
    const sections = [
      { id: "section-1", title: "Chỉ số nha chu", startPage: 1, endPage: 2, source: "heading" as const },
      { id: "section-2", title: "Materials", startPage: 3, endPage: 3, source: "heading" as const },
    ];
    const { pages: instructional, guides } = quizStudyMaterials(pages, sections);
    expect(instructional.map((page) => page.text)).toEqual([
      "BÀI 1. CHỈ SỐ NHA CHU\nTác giả chương\n\nMô nha chu và các dấu hiệu khám.",
      "",
      "Chapter 2 Materials\n\nThe teaching section resumes here.",
    ]);
    expect(guides.get("section-1")).toEqual({
      objectives: ["Mô tả chỉ số", "Phân biệt các tiêu chí liên quan"],
      patterns: ["distinguish_findings", "interpret_case"],
    });
    expect(guides.get("section-2")).toEqual({
      objectives: ["Compare the two mechanisms."], patterns: ["compare_mechanisms"],
    });
    expect(sectionLearningText(pages, sections)[0].text).toContain("MỤC TIÊU");
  });

  it("leaves prose after an ambiguous objective heading in evidence", () => {
    const pages = [{ page: 1, text: "Mục tiêu của phép đo\nMô tả chuẩn được trình bày trước.\nMỤC TIÊU\nĐo là so sánh với mẫu chuẩn." }];
    const sections = [{ id: "section-1", title: "Phép đo", startPage: 1, endPage: 1, source: "heading" as const }];
    expect(quizStudyMaterials(pages, sections)).toEqual({ pages, guides: new Map() });
  });

  it("recovers explicit interleaved teaching without exposing questions, solutions or references", () => {
    const pages = [
      { page: 1, text: [
        "Phép đo được thực hiện trong mẫu kín.",
        "TỰ LƯỢNG GIÁ",
        "Câu 1. So sánh hai cơ chế.",
        "A. NỘI DUNG BÀI HỌC",
        "Một lựa chọn không phải nội dung giảng.",
        "2. NỘI DUNG HỌC TẬP",
        "NỘI DUNG BÀI HỌC:",
        "Phép đo thứ hai dùng mẫu mở.",
        "TỰ ĐÁNH GIÁ",
        "Câu 1. Bệnh nhân có dấu hiệu nào?",
        "ĐÁP ÁN",
        "1. B. Đây là đáp án, không phải dữ kiện.",
      ].join("\n") },
      { page: 2, text: [
        "INSTRUCTIONAL CONTENT",
        "Hai phép đo có điều kiện khác nhau.",
        "TÀI LIỆU THAM KHẢO",
        "LESSON CONTENT",
        "Phần này vẫn ở trong tài liệu tham khảo.",
      ].join("\n") },
    ];
    const sections = [{ id: "section-1", title: "Phép đo", startPage: 1, endPage: 2, source: "heading" as const }];
    const current = quizStudyMaterials(pages, sections, true);
    expect(current.pages.map(({ page, text }) => [page, text])).toEqual([
      [1, "Phép đo được thực hiện trong mẫu kín.\n\nPhép đo thứ hai dùng mẫu mở."],
      [2, "Hai phép đo có điều kiện khác nhau."],
    ]);
    expect(current.guides.get("section-1")?.patterns).toEqual(["compare_mechanisms", "interpret_case", "distinguish_findings"]);
    expect(quizStudyMaterials(pages, sections).pages.map(({ text }) => text)).toEqual([
      "Phép đo được thực hiện trong mẫu kín.", "",
    ]);
  });
});

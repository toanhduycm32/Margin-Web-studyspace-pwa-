import { describe, expect, it } from "vitest";
import { boundedReadablePages, detectHeadingSections, documentSections, quizStudyMaterials, studyMaterials, sectionLearningText } from "./structure";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { extractTextPages, partitionSectionPages } from "./extract";

describe("source structure and processing segments", () => {
  it("uses glyph location to separate a repeated footer from an identical repeated lesson", async () => {
    const lesson = "Áp suất tăng khi thể tích giảm ở nhiệt độ cố định.";
    const extractAt = (y: number) => extractTextPages({ numPages: 20, getPage: async (page: number) => ({
      view: [0, 0, 600, 800],
      getTextContent: async () => ({ items: [{ str: lesson, width: 260, transform: [12, 0, 0, 12, 80, page === 7 ? 410 : y], hasEOL: true }] }),
    }) } as unknown as PDFDocumentProxy, () => {});
    const repeated = await extractAt(430);
    expect(boundedReadablePages(repeated).filter(({ text }) => text === lesson)).toHaveLength(20);
    expect(boundedReadablePages(repeated, true).filter(({ text }) => text)).toHaveLength(0);
    const scan = await extractAt(13);
    expect(boundedReadablePages(scan).filter(({ text }) => text)).toEqual([{ page: 7, text: lesson }]);
  });
  it("preserves different chapters on consecutive pages", () => {
    const pages = ["Gradient Descent", "Learning Rate and Evidence", "Generalization"]
      .map((title, index) => ({ page: index + 1, text: `Chapter ${index + 1} ${title}\nSource content.` }));
    expect(detectHeadingSections(pages).map((section) => [section.startPage, section.endPage]))
      .toEqual([[1, 1], [2, 2], [3, 3]]);
  });
  it("uses numeric PDF bookmarks including page zero", async () => {
    const pdf = { getOutline: async () => [{ title: "Foundations", dest: [0] }, { title: "Practice", dest: [1] }] } as unknown as PDFDocumentProxy;
    const pages = [{ page: 1, text: "Chapter 1 Introduction" }, { page: 2, text: "Chapter 2 Exercises" }];
    const sections = await documentSections(pdf, pages);
    expect(sections.map((section) => section.title)).toEqual(["Foundations", "Practice"]);
    expect(sections.every((section) => section.source === "outline")).toBe(true);
    expect(await documentSections(pdf, pages, true)).toEqual(sections);
  });
  it("restores actual chapter openings swallowed by references in a sparse outline", async () => {
    const pdf = { getOutline: async () => [{ title: "Mở đầu", dest: [0] }, { title: "Tổng kết", dest: [9] }] } as unknown as PDFDocumentProxy;
    const pages = [
      "CHƯƠNG I: CẤU TẠO\nNội dung về cấu trúc.",
      "TÀI LIỆU THAM KHẢO\nNguồn đầu tiên.",
      "Tác giả thứ nhất.\nTác giả thứ hai.\nẤn phẩm bổ sung.\nChương IV trong sách trích dẫn\nDữ liệu thuộc thư mục.",
      "MỤC LỤC\nCHƯƠNG IX: Một mục trong danh sách\nPhụ lục mục lục.",
      "CHƯƠNG II: VẬN HÀNH\nVai trò của bộ điều khiển được giải thích tại đây.",
      "Tài liệu tham khảo\nNguồn thứ hai.",
      "CHƯƠNG II: VẬN HÀNH\nNhan đề đầu trang lặp trong thư mục.",
      "CHƯƠNG III: KIỂM TRA\nCác bước xác nhận của quy trình.",
      "Nội dung giảng tiếp theo.",
      "CHƯƠNG IV: TỔNG KẾT\nTóm tắt quá trình.",
    ].map((text, index) => ({ page: index + 1, text }));
    const original = await documentSections(pdf, pages);
    expect(original.map(({ startPage, endPage }) => [startPage, endPage])).toEqual([[1, 9], [10, 10]]);
    expect(quizStudyMaterials(pages, original, true).pages[4].text).toBe("");

    const recovered = await documentSections(pdf, pages, true);
    expect(recovered.map(({ startPage, endPage, source }) => [startPage, endPage, source])).toEqual([
      [1, 4, "outline"], [5, 7, "heading"], [8, 9, "heading"], [10, 10, "outline"],
    ]);
    const teaching = quizStudyMaterials(pages, recovered, true).pages.map(({ text }) => text);
    expect(teaching[4]).toContain("Vai trò của bộ điều khiển");
    expect(teaching[7]).toContain("Các bước xác nhận");
    expect(teaching.slice(1, 4).concat(teaching.slice(5, 7))).toEqual(["", "", "", "", ""]);
    expect(sectionLearningText(pages, recovered)[4].text).toContain("Vai trò của bộ điều khiển");
  });
  it("marks overwhelmingly repeated short standalone text as unreadable while retaining real source text", () => {
    const marker = "Mã bản sao của tài liệu lưu hành";
    const body = `Nội dung mới của chương viết về phương pháp đọc bảng.\n${marker}`;
    const pages = Array.from({ length: 20 }, (_, index) => ({ page: index + 1, text: index === 3 ? body :
      index === 7 ? "" : index === 13 ? "Câu ngắn có nội dung riêng." : marker }));
    const screened = boundedReadablePages(pages);
    expect(screened.map(({ page }) => page)).toEqual(pages.map(({ page }) => page));
    expect(screened.filter(({ text }) => text).map(({ text }) => text)).toEqual([body, "Câu ngắn có nội dung riêng."]);
    expect(pages[0].text).toBe(marker);
    expect(boundedReadablePages(pages.slice(0, 10))).toEqual(pages.slice(0, 10));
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

it.each(["Đáp án: 1.A, 2.B", "Answer key: 1-A", "Đáp số: 42"])("holds back inline keys %s from both consumers", key => {
  const first = "Cách đối chiếu đáp án cần tính đến điều kiện đo.";
  const next = "Chỉ so sánh trong cùng điều kiện.";
  const pages = [{ page: 1, text: [first, key, "3. C", "NỘI DUNG BÀI HỌC", next].join("\n") }];
  const sections = [{ id: "a", title: "Phép đo", startPage: 1, endPage: 1, source: "heading" as const }];
  for (const kind of ["quiz", "summary"] as const)
    expect(studyMaterials(pages, sections, kind).pages[0].text).toBe(first + "\n\n" + next);
});

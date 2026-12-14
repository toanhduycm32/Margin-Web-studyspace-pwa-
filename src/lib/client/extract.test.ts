import { describe, expect, it } from "vitest";
import { extractPageText, MAX_CHUNK_CHARACTERS, MAX_CHUNKS, partitionPages } from "./extract";

describe("whole-PDF extraction partition", () => {
  it("covers every page in order without truncating", () => {
    const pages = Array.from({ length: 6 }, (_, index) => ({ page: index + 1, text: `Topic ${index + 1} `.repeat(3000) }));
    const chunks = partitionPages(pages);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks[0].startPage).toBe(1);
    expect(chunks.at(-1)?.endPage).toBe(6);
    for (let index = 1; index < chunks.length; index++) expect(chunks[index].startPage).toBe(chunks[index - 1].endPage + 1);
    for (let page = 1; page <= 6; page++) expect(chunks.some((chunk) => chunk.text.includes(`Topic ${page}`))).toBe(true);
  });
  it("records pages without readable text", () => {
    const chunks = partitionPages([{ page: 1, text: "Introductory material with enough readable words." }, { page: 2, text: "" }]);
    expect(chunks.flatMap((chunk) => chunk.emptyPages)).toEqual([2]);
  });
  it("does not mistake short readable pages for image-only pages", () => {
    const chunks = partitionPages([{ page: 1, text: "A short theorem." }]);
    expect(chunks[0].emptyPages).toEqual([]);
  });
  it("rejects a missing page instead of claiming full coverage", () => {
    expect(() => partitionPages([{ page: 1, text: "A" }, { page: 3, text: "B" }])).toThrow("incomplete");
  });
  it("preserves PDF line endings and paragraph structure for study prompts", () => {
    const text = extractPageText([
      { str: "Chapter 1", hasEOL: true },
      { str: "A definition", hasEOL: true },
      { str: "An example", hasEOL: false },
    ] as Parameters<typeof extractPageText>[0]);
    expect(partitionPages([{ page: 1, text }])[0].text).toContain("Chapter 1\nA definition\nAn example");
  });
  it("reads two geometric columns top to bottom while keeping a spanning heading", () => {
    const line = (str: string, x: number, y: number, width: number) =>
      ({ str, width, transform: [12, 0, 0, 12, x, y], hasEOL: true });
    const items = [line("Bài 1: cấu trúc răng", 80, 760, 440),
      ...[700, 680, 660, 640].flatMap((y, index) => [
        line(`Ý trái ${index + 1} mô tả cấu trúc.`, 80, y, 205),
        line(`Ý phải ${index + 1} mô tả chức năng.`, 340, y, 215),
      ])];
    const text = extractPageText(items as Parameters<typeof extractPageText>[0], [0, 0, 620, 800]);
    expect(text.indexOf("Bài 1")).toBeLessThan(text.indexOf("Ý trái 1"));
    expect(text.indexOf("Ý trái 4")).toBeLessThan(text.indexOf("Ý phải 1"));
    expect(text.indexOf("Ý phải 1")).toBeLessThan(text.indexOf("Ý phải 4"));
  });
  it("preserves stream order when item geometry is incomplete", () => {
    const items = [{ str: "Đầu bài", hasEOL: true }, { str: "Nội dung tiếp theo", hasEOL: true }];
    expect(extractPageText(items as Parameters<typeof extractPageText>[0], [0, 0, 620, 800]))
      .toBe("Đầu bài\nNội dung tiếp theo");
  });
  it("separates a quantitative table from aligned columns of prose below it", () => {
    const line = (str: string, x: number, y: number) =>
      ({ str, width: 192, transform: [12, 0, 0, 12, x, y], hasEOL: true });
    const items = [
      ...[700, 680, 660].flatMap((y, i) => [line(`Reservoir sample ${i}`, 50, y), line(`Mass in grams: ${i + 2}.0`, 340, y)]),
      ...[620, 600, 580, 560].flatMap((y, i) => [
        line(`Left discussion ${i} continues.`, 50, y), line(`Right discussion ${i} continues.`, 340, y),
      ]),
    ];
    const text = extractPageText(items as Parameters<typeof extractPageText>[0], [0, 0, 620, 800]);
    expect(text).toContain("Reservoir sample 1 │ Mass in grams: 3.0");
    expect(text.indexOf("Left discussion 3")).toBeLessThan(text.indexOf("Right discussion 0"));
  });
  it("does not infer measurements from ordered list numbers", () => {
    const line = (str: string, x: number, y: number) =>
      ({ str, width: 192, transform: [12, 0, 0, 12, x, y], hasEOL: true });
    const items = [700, 680, 660, 640].flatMap((y, i) => [
      line(`${i + 1}. Outline of the first lesson`, 50, y),
      line(`${i + 5}. Outline of the next lesson`, 340, y),
    ]);
    const text = extractPageText(items as Parameters<typeof extractPageText>[0], [0, 0, 620, 800]);
    expect(text).not.toContain(" │ ");
    expect(text.indexOf("4. Outline")).toBeLessThan(text.indexOf("5. Outline"));
  });
  it("restores a displaced objective heading before its list", () => {
    const text = extractPageText([
      { str: "Sau khi học xong sinh viên có khả năng:", hasEOL: true },
      { str: "1. Trình bày nguyên nhân", hasEOL: true },
      { str: "Sợi A dẫn truyền cảm giác.", hasEOL: true },
      { str: "MỤC TIÊU", hasEOL: false },
    ] as Parameters<typeof extractPageText>[0]);
    expect(text).toBe("MỤC TIÊU\nSau khi học xong sinh viên có khả năng:\n1. Trình bày nguyên nhân\nSợi A dẫn truyền cảm giác.");
  });
  it("removes a wide synthetic Vietnamese font space while retaining real word spaces", () => {
    const item = (str: string, width: number, x: number, hasEOL = false) =>
      ({ str, width, transform: [13, 0, 0, 13, x, 100], hasEOL });
    const broken = extractPageText([item("có ngu", 62, 100), item(" ", 12.3, 162),
      item("ồ", 6.5, 174.3), item("n gốc", 35, 180.8, true)] as Parameters<typeof extractPageText>[0]);
    expect(broken).toBe("có nguồn gốc");
    const real = extractPageText([item("tủy răng trong", 90, 100), item(" ", 8.7, 190),
      item("ố", 6.5, 198.7), item("ng tủy", 38, 205.2, true)] as Parameters<typeof extractPageText>[0]);
    expect(real).toBe("tủy răng trong ống tủy");
    const shortWord = extractPageText([item("có", 18, 100), item(" ", 8.7, 118),
      item("ố", 6.5, 126.7), item("ng tủy", 38, 133.2, true)] as Parameters<typeof extractPageText>[0]);
    expect(shortWord).toBe("có ống tủy");
    const narrow = extractPageText([item("Mạch máu đi vào t", 94, 100), item(" ", 3.2, 194),
      item("ủ", 6.5, 197.2), item("y là", 29, 203.7, true)] as Parameters<typeof extractPageText>[0]);
    expect(narrow).toBe("Mạch máu đi vào tủy là");
    const cluster = extractPageText([item("có th", 65, 100), item(" ", 3.2, 165),
      item("ể", 6.5, 168.2), item(" gây", 29, 174.7, true)] as Parameters<typeof extractPageText>[0]);
    expect(cluster).toBe("có thể gây");
    const zeroWidthVowel = extractPageText([item("vào t", 30, 100), item("ủ", 0, 135.8, false),
      item(" ", 12.3, 130), item("y là", 28, 142.3, true)] as Parameters<typeof extractPageText>[0]);
    expect(zeroWidthVowel).toBe("vào tủy là");
    const vowelAndRealSpace = extractPageText([item("có th", 50.6, 200.9), item("ể", 0, 263.8),
      item(" ", 21.7, 251.5), item("có các", 33.2, 273.2, true)] as Parameters<typeof extractPageText>[0]);
    expect(vowelAndRealSpace).toBe("có thể có các");
    const leadingRealSpace = extractPageText([item("Đáp", 21.6, 139.1), item(" ứ", 0, 163.9),
      item(" ", 10.3, 160.7), item("ng miễn", 40, 171, true)] as Parameters<typeof extractPageText>[0]);
    expect(leadingRealSpace).toBe("Đáp ứng miễn");
    const finalConsonant = extractPageText([item("của răn", 20, 368.3), item(" ", 5.8, 388.3),
      item("g", 6.5, 394.1, true)] as Parameters<typeof extractPageText>[0]);
    expect(finalConsonant).toBe("của răng");
    const clusterRun = extractPageText([item("th", 10, 100), item(" ", 5.8, 110),
      item("ói quen", 42, 115.8, true)] as Parameters<typeof extractPageText>[0]);
    expect(clusterRun).toBe("thói quen");
    const plainVowel = extractPageText([item("qu", 12, 100), item(" ", 5.8, 112),
      item("a điểm", 42, 117.8, true)] as Parameters<typeof extractPageText>[0]);
    expect(plainVowel).toBe("qua điểm");
    const capitalCluster = extractPageText([item("thân răng. Gi", 133.7, 200.69), item("ữ", 0, 351.91),
      item(" ", 24.59, 334.4), item("a thân răng", 61, 358.99, true)] as Parameters<typeof extractPageText>[0]);
    expect(capitalCluster).toBe("thân răng. Giữa thân răng");
    const medialCluster = extractPageText([item("có nhi", 58, 279.05), item("ề", 0, 355.15),
      item(" ", 23.85, 337.05), item("u ngà", 29, 360.91, true)] as Parameters<typeof extractPageText>[0]);
    expect(medialCluster).toBe("có nhiều ngà");
    expect(extractPageText([item("A - ", 24, 100), item("", 6.4, 124, true)] as Parameters<typeof extractPageText>[0]))
      .toBe("A - δ");
  });
  it("stops when the full PDF would exceed processing capacity", () => {
    const pageText = "x".repeat(MAX_CHUNK_CHARACTERS - 16);
    const pages = Array.from({ length: MAX_CHUNKS + 1 }, (_, index) => ({ page: index + 1, text: pageText }));
    expect(() => partitionPages(pages)).toThrow("whole-document processing capacity");
  });
});

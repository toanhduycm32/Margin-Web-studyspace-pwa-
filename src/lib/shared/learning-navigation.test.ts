import { describe, expect, it } from "vitest";
import { sourcePlacement } from "./learning-navigation";
import { sourceEvidence } from "./source-evidence";

function placements(source: string, excerpt: string, start = 1, end = start) {
  const anchor = sourceEvidence(source).anchors.find((item) => item.text.includes(excerpt));
  expect(anchor).toBeDefined();
  return [sourcePlacement(source, excerpt, start, end), sourcePlacement(source, excerpt, start, end, anchor!.id)];
}

describe("source subtopic navigation", () => {
  it("retains a real parent heading through numbered facts and numeric prose", () => {
    const source = "Page 46\n1.1. Mô liên kết\nCác sợi có các chức năng sau:\n" +
      "1. Tăng cường cho lợi viền bám chặt vào răng\n" +
      "2. Cung cấp độ vững chắc cần thiết để chống lại các lực nhai\n" +
      "3. Liên kết các cấu trúc liền kề.\n" +
      "3 phút sau khi tiêm, ghi nhận kết quả quan sát.\n" +
      "Kết quả cần được đối chiếu với điều kiện ban đầu.";
    for (const excerpt of ["1. Tăng cường cho lợi viền bám chặt vào răng", "3 phút sau khi tiêm", "Kết quả cần"]) {
      for (const placement of placements(source, excerpt, 46)) {
        expect(placement.subtopic).toBe("1.1. Mô liên kết");
        expect(placement.startPage).toBe(46);
      }
    }
  });

  it.each([
    "Page 1\nCác chức năng gồm:\n1. Tăng cường độ ổn định\nĐặc điểm này được quan sát trong thí nghiệm.",
    "Page 1\nCác chức năng gồm:\nPage 2\n1. Tăng cường độ ổn định\nĐặc điểm này được quan sát trong thí nghiệm.",
    "Page 1\n1. Tăng cường độ ổn định\n2. Duy trì cấu trúc\nĐặc điểm này được quan sát trong thí nghiệm.",
    "Page 1\nCác chức năng gồm:\n1. Giữ cấu trúc.\n2. Tăng độ bền\nĐặc điểm này được quan sát trong thí nghiệm.",
    "Page 1\n3 phút sau khi tiêm, ghi lại kết quả.\nĐặc điểm này được quan sát trong thí nghiệm.",
    "Page 1\n3.5 mg được dùng trong phép đo.\nĐặc điểm này được quan sát trong thí nghiệm.",
    "Page 1\nGiới hạn được ghi nhận là\n1.5 T trong phép đo\nvà được đối chiếu với thiết bị.\nĐặc điểm này được quan sát trong thí nghiệm.",
  ])("falls back to the page when only a list or numeric prose is available: %s", (source) => {
    for (const placement of placements(source, "Đặc điểm này", 1, 2)) {
      expect(placement.subtopic).toBeUndefined();
      expect(placement.sourceLocations?.length).toBeGreaterThan(0);
    }
  });

  it("preserves single-level titles with body paragraphs and multilevel descendants", () => {
    const source = "Page 1\n1. Tổng quan\nNội dung mở đầu trình bày phạm vi khảo sát.\n" +
      "2. Phương pháp\n2.1. Thu thập dữ liệu\nDữ liệu được ghi nhận theo quy trình.\n" +
      "2.1.1. Điều kiện đo\nThiết bị được kiểm tra trước khi sử dụng.\n" +
      "3. Phân tích kết quả\nKết quả cần được đối chiếu với nguồn.";
    for (const [excerpt, heading] of [
      ["Nội dung mở đầu", "1. Tổng quan"],
      ["2. Phương pháp", "2. Phương pháp"],
      ["Dữ liệu được", "2.1. Thu thập dữ liệu"],
      ["Thiết bị được", "2.1.1. Điều kiện đo"],
      ["Kết quả cần", "3. Phân tích kết quả"],
    ]) {
      for (const placement of placements(source, excerpt)) expect(placement.subtopic).toBe(heading);
    }
  });
});

import { describe, expect, it } from "vitest";
import { prepareDocumentUnderstanding } from "./document-understanding";

describe("temporary document understanding", () => {
  it("keeps source-located conditions and classifications without making new claims", () => {
    const source = `Page 3\nBộ răng hỗn hợp là bộ răng có cả răng sữa và răng vĩnh viễn.\nBộ răng này được chia thành ba giai đoạn phát triển khác nhau.\nPage 4\nKhi răng hàm sữa mất sớm, răng vĩnh viễn có thể nghiêng vào khoảng trống.\nChẩn đoán chỉ dựa vào một triệu chứng có thể thiếu căn cứ.`;
    const result = prepareDocumentUnderstanding(source);
    expect(result.cues.length).toBeGreaterThan(0);
    for (const cue of result.cues) {
      expect(source).toContain(cue.excerpt);
      expect([3, 4]).toContain(cue.page);
    }
    expect(result.cues.some((cue) => cue.kind === "condition")).toBe(true);
    expect(result.clinicalOpportunity).toBe(true);
  });
});

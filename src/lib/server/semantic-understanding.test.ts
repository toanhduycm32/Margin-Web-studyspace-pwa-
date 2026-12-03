import { expect, it } from "vitest";
import { parseSemantic, semanticTaskPrompt } from "./semantic-understanding";
import { retryAfterMilliseconds } from "./nvidia";

const scope = { section: { id: "section-3", title: "Bài 3", startPage: 30,
  endPage: 40, source: "heading" as const }, startPage: 32, endPage: 35 };

it("keeps grounded semantic relations and rejects page drift", () => {
  const result = parseSemantic(JSON.stringify({ targets: [
    { page: 33, concept: "Viêm lợi", relation: "Mô lợi viêm; chưa suy mất bám dính",
      condition: "Trong mô tả viêm lợi", assess: "Phân biệt viêm lợi và viêm quanh răng" },
    { page: 55, concept: "Ngoài cụm", relation: "Sai", condition: "", assess: "Sai" },
  ], limitations: ["Trang 34 có chú thích hình thiếu chữ"] }), scope);
  expect(result.targets).toHaveLength(1);
  expect(result.targets[0].page).toBe(33);
  expect(semanticTaskPrompt(result, 33, 33)).toContain("Phân biệt viêm lợi");
  expect(() => parseSemantic('{"targets":[]}', scope)).toThrow("chưa có quan hệ");
});

it("converts provider retry instructions without accepting unbounded delays", () => {
  expect(retryAfterMilliseconds("12")).toBe(12_000);
  expect(retryAfterMilliseconds("Thu, 03 Dec 2026 06:01:00 GMT", Date.parse("Thu, 03 Dec 2026 06:00:00 GMT"))).toBe(60_000);
  expect(retryAfterMilliseconds("999999")).toBe(300_000);
  expect(retryAfterMilliseconds("invalid")).toBeUndefined();
});

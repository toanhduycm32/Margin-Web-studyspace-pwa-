import { expect, it, vi } from "vitest";
import { parseSemantic, semanticRefFor, semanticRequestHash, semanticTaskPrompt } from "./semantic-understanding";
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

it("accepts compact semantic records without repeating knowledge fields or silently cutting the list", () => {
  const records = Array.from({ length: 32 }, (_, index) => ({ p: 32 + index % 4,
    k: `Quan hệ ${index + 1} đúng khi điều kiện ${index + 1} có mặt`,
    q: `Phân biệt điều kiện ${index + 1}` }));
  const result = parseSemantic(JSON.stringify({ targets: records, limitations: [] }), scope);
  expect(result.targets).toHaveLength(32);
  expect(result.targets[0].concept).toContain("điều kiện 1");
  expect(semanticTaskPrompt(result, 32, 32)).not.toContain("điều kiện: không nêu");
});

it("keeps readable semantic siblings but rejects a wholly corrupted map for bounded repair", () => {
  const good = { p: 33, k: "Men răng phủ ngà thân răng", q: "Phân biệt mô phủ thân răng" };
  const broken = { p: 34, k: "Chỉ định。这款 ›", q: "Áp dụng chỉ địnhikawa" };
  const fused = { p: 34, k: "Điều trị mà_fill_trám hoặc điều trị tủy", q: "Phân biệt điều trị" };
  const result = parseSemantic(JSON.stringify({ targets: [good, broken, fused], limitations: [] }), scope);
  expect(result.targets).toHaveLength(1);
  expect(result.targets[0].concept).toBe(good.k);
  expect(() => parseSemantic(JSON.stringify({ targets: [broken] }), scope))
    .toThrow("chưa có quan hệ");
});

it("retains only source excerpts found on the target page", () => {
  const source = "Page 32\nMen răng phủ thân răng và ngà nằm bên dưới.\n\nPage 33\nTủy chứa mạch máu và thần kinh.";
  const result = parseSemantic(JSON.stringify({ targets: [
    { p: 32, e: "Men răng phủ thân răng", k: "Men phủ thân răng", q: "Phân biệt vị trí men" },
    { p: 33, e: "Men răng phủ thân răng", k: "Tủy chứa mạch máu", q: "Phân biệt thành phần tủy" },
  ] }), { ...scope, text: source });
  expect(result.targets[0].sourceExcerpt).toBe("Men răng phủ thân răng");
  expect(result.targets[1].sourceExcerpt).toBeUndefined();
  expect(semanticTaskPrompt(result, 32, 32)).toContain("nguồn: Men răng phủ thân răng");
});

it("binds a Drive semantic reference to the effective prompt and reasoning policy", () => {
  const input = { operationId: "00000000-0000-4000-8000-000000000001",
    documentId: "doc", sourceMd5: "0".repeat(32), groupIndex: 2,
    section: scope.section, startPage: 32, endPage: 35,
    text: "Page 32\nMen răng phủ mặt ngoài ngà thân răng. ".repeat(300) };
  vi.stubEnv("APP_ORIGIN", "http://localhost:3000");
  vi.stubEnv("MARGIN_LOCAL_LONG_RUNNING", "1");
  const local = semanticRefFor(input);
  expect(local).toMatch(/^semantic-00000000-0000-4000-8000-000000000001-2-[a-f0-9]{20}\.json$/);
  expect(semanticRequestHash({ ...input, text: `${input.text} Ngà nằm dưới men.` }))
    .not.toBe(semanticRequestHash(input));
  vi.stubEnv("MARGIN_LOCAL_LONG_RUNNING", "0");
  expect(semanticRefFor(input)).not.toBe(local);
  vi.unstubAllEnvs();
});

it("converts provider retry instructions without accepting unbounded delays", () => {
  expect(retryAfterMilliseconds("12")).toBe(12_000);
  expect(retryAfterMilliseconds("Thu, 03 Dec 2026 06:01:00 GMT", Date.parse("Thu, 03 Dec 2026 06:00:00 GMT"))).toBe(60_000);
  expect(retryAfterMilliseconds("999999")).toBe(300_000);
  expect(retryAfterMilliseconds("invalid")).toBeUndefined();
});

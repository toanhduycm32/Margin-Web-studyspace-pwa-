import { expect, it } from "vitest";
import { withSummaryPeer } from "./summary-peer";
import { MAX_CHUNK_REQUEST_BYTES } from "../shared/limits";

const body = (index: number, text = "Nội dung tiếng Việt.", extra: Record<string, unknown> = {}) => JSON.stringify({
  kind: "summary", chunkIndex: index, startPage: index + 2, endPage: index + 2,
  text: `Page ${index + 2}\n${text}`, section: { id: "section-1", startPage: 1, endPage: 5 }, ...extra,
});
it("adds a small same-lesson peer without changing either member body", () => {
  const a = body(0), b = body(1), result = JSON.parse(withSummaryPeer(a, b));
  expect(result.selectionPeer).toEqual(JSON.parse(b)); delete result.selectionPeer;
  expect(result).toEqual(JSON.parse(a));
  expect(withSummaryPeer(a, body(1, "Nội dung.", { kind: "quiz" }))).toBe(a);
});
it("counts full neighbor context, so oversized speculation falls back to the unchanged single request", () => {
  const text = "ệ".repeat(24_000);
  const a = body(0, text, { boundaryContext: { before: { page: 1, text } } });
  const b = body(1, text, { boundaryContext: { after: { page: 4, text } } });
  expect(new TextEncoder().encode(a).byteLength).toBeLessThan(MAX_CHUNK_REQUEST_BYTES);
  expect(new TextEncoder().encode(JSON.stringify({ ...JSON.parse(a), selectionPeer: JSON.parse(b) })).byteLength).toBeGreaterThan(MAX_CHUNK_REQUEST_BYTES);
  expect(withSummaryPeer(a, b)).toBe(a);
});
it("also enforces the actual UTF8 request byte bound including metadata", () => {
  const a = body(0, "đ".repeat(8000), { extraMetadata: "x".repeat(100_000) });
  const b = body(1, "đ".repeat(8000), { extraMetadata: "x".repeat(100_000) });
  expect(new TextEncoder().encode(a).byteLength).toBeLessThan(MAX_CHUNK_REQUEST_BYTES);
  expect(withSummaryPeer(a, b)).toBe(a);
  expect(withSummaryPeer(a, "malformed")).toBe(a);
});

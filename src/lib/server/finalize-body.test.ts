import { gzipSync } from "node:zlib";
import { afterEach, expect, it, vi } from "vitest";
import { finalizeRequest } from "../client/finalize-request";
import { MAX_DECODED_FINALIZE_BYTES, MAX_FINALIZE_BYTES } from "../shared/limits";
import { signMap, verifyMap } from "./crypto";
import { readFinalizeBody } from "./finalize-body";

const url = "http://localhost/api/ai/finalize";
const compressed = (body: BodyInit) => new Request(url, {
  method: "POST", headers: { "Content-Type": "application/gzip" }, body,
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

it.each([false, true])("round-trips a large Vietnamese signed map envelope (partial=%s)", async (partial) => {
  vi.stubEnv("SESSION_SECRET", Buffer.alloc(32, 9).toString("base64"));
  const map = { title: "Thử nghiệm răng – tủy", text: "Độ nhạy và điều kiện đo. ".repeat(1400) };
  const payload = { partial, maps: Array.from({ length: 100 }, (_, chunkIndex) => {
    const value = { ...map, chunkIndex };
    return { map: value, signature: signMap(value) };
  }) };
  expect(Buffer.byteLength(JSON.stringify(payload))).toBeGreaterThan(MAX_FINALIZE_BYTES);
  const request = new Request(url, await finalizeRequest(payload));
  expect(request.headers.get("content-type")).toBe("application/gzip");
  const result = await readFinalizeBody(request);
  expect(result).toEqual(payload);
  expect(result.maps.every(({ map, signature }) => verifyMap(map, signature))).toBe(true);
  expect(verifyMap({ ...result.maps[0].map, chunkIndex: 1 }, result.maps[0].signature)).toBe(false);
});

it("keeps small requests and supported uncompressed fallbacks readable", async () => {
  const small = { maps: [] };
  expect((await finalizeRequest(small)).body).toBe(JSON.stringify(small));
  vi.stubGlobal("CompressionStream", undefined);
  const larger = { text: "x".repeat(1_200_000) };
  expect(await readFinalizeBody(new Request(url, await finalizeRequest(larger)))).toEqual(larger);
  await expect(finalizeRequest({ text: "x".repeat(MAX_FINALIZE_BYTES) })).rejects.toThrow(/quá lớn/);
});

it("enforces both limits and rejects corrupt gzip and invalid decoded JSON", async () => {
  const oversized = new Uint8Array(MAX_FINALIZE_BYTES + 1);
  await expect(readFinalizeBody(compressed(oversized))).rejects.toMatchObject({ status: 413 });
  await expect(readFinalizeBody(new Request(url, { method: "POST", body: oversized }))).rejects.toMatchObject({ status: 413 });
  const expanded = gzipSync("x".repeat(MAX_DECODED_FINALIZE_BYTES + 1));
  await expect(readFinalizeBody(compressed(expanded))).rejects.toMatchObject({ status: 413 });
  await expect(readFinalizeBody(compressed("not gzip"))).rejects.toMatchObject({ status: 400 });
  await expect(readFinalizeBody(compressed(gzipSync("not JSON")))).rejects.toMatchObject({ status: 400 });
});

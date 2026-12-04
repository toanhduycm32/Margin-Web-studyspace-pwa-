import { afterEach, expect, it, vi } from "vitest";
import { processChunk, finalize, type ChunkInput } from "./pipeline";
import { getMap, saveMap, saveArtifact } from "./store";
import { verifyMap } from "./crypto";
import type { SignedMap } from "../shared/types";
import type { CheckpointValue } from "./generation-checkpoints";
import { ASSESSMENT_WORK_VERSION, SUMMARY_WORK_VERSION } from "../shared/limits";
import { prepareSemantic } from "./semantic-understanding";
import { sourceEvidence } from "../shared/source-evidence";

const checkpointValues = vi.hoisted(() => new Map<string, CheckpointValue>());
const semanticRecords = vi.hoisted(() => new Map<string, { value: unknown; properties: Record<string, string> }>());
vi.mock("./google", () => ({
  findAppData: async (token: string, name: string) => {
    const id = `${token}:${name}`;
    const entry = semanticRecords.get(id);
    return entry ? { id, appProperties: entry.properties } : null;
  },
  readAppData: async (_token: string, key: string) => structuredClone(semanticRecords.get(key)?.value),
  createAppData: async (token: string, name: string, value: unknown, properties: Record<string, string>) => {
    semanticRecords.set(`${token}:${name}`, { value: structuredClone(value), properties });
  },
}));
vi.mock("./checkpoint-store", () => ({ driveCheckpointStore: (_principal: unknown, scope: string) => ({
  read: async (key: string) => checkpointValues.get(`${scope}:${key}`) || null,
  write: async (key: string, value: CheckpointValue) => { checkpointValues.set(`${scope}:${key}`, value); },
}) }));
vi.mock("./store", () => ({
  generationOperation: vi.fn(async () => ({ startedAt: "2026-11-27T01:00:00.000Z" })),
  getDocumentRecord: vi.fn(async () => ({})), checkedPdf: vi.fn(async () => ({ md5Checksum: "a".repeat(32) })),
  getMap: vi.fn(), saveMap: vi.fn(), saveArtifact: vi.fn(),
}));
vi.mock("./ai-admission", () => ({ withAiAdmission: async (_principal: unknown, fn: (reserve: () => Promise<void>) => unknown) => fn(async () => {}) }));
afterEach(() => { semanticRecords.clear(); checkpointValues.clear(); vi.resetAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

it("stores useful model prose in one call and reuses its signed Drive map", async () => {
  vi.stubEnv("NVIDIA_API_KEY", "test-key-only");
  vi.stubEnv("SESSION_SECRET", Buffer.alloc(32, 7).toString("base64"));
  const maps = new Map<string, SignedMap>();
  vi.mocked(getMap).mockImplementation(async (_token, name) => maps.get(name) || null);
  vi.mocked(saveMap).mockImplementation(async (_token, name, map) => { maps.set(name, structuredClone(map)); });
  const fixed = "Phương pháp được áp dụng khi có đồng thời điều kiện A và B. Ngoại lệ C cần được loại trừ trước khi áp dụng phương pháp trong tình huống đã nêu. Điều kiện D cũng phải được bảo đảm.";
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ choices: [{ finish_reason: "stop", message: { content: fixed } }] }));
  vi.stubGlobal("fetch", fetch);
  const principal = { sub: "alice", accessToken: "alice-token" };
  const input: ChunkInput = { kind: "summary", operationId: "12345678-1234-1234-1234-123456789abc",
    documentId: "file12345678", sourceMd5: "a".repeat(32), chunkIndex: 0, chunkCount: 1,
    startPage: 1, endPage: 1, pageCount: 1, requestedCount: 0, emptyPages: [],
    text: `Page 1\n${fixed}`,
    section: { id: "section-1", title: "Điều kiện áp dụng", startPage: 1, endPage: 1, source: "heading" },
    summaryProfile: "medical", wordTarget: 40 };
  const result = await processChunk(principal, input);
  if ("pending" in result) throw Error("Expected accepted map");
  expect(result.map.digest).toBe(fixed);
  expect(verifyMap(result.map, result.signature)).toBe(true);
  expect(await processChunk(principal, input)).toEqual(result);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(saveMap).toHaveBeenCalledTimes(1);
  await finalize(principal, { kind: "summary", operationId: input.operationId, documentId: input.documentId,
    sourceMd5: input.sourceMd5, requestedCount: 0, summaryProfile: "medical",
    maps: [JSON.parse(JSON.stringify(result))] });
  expect(saveArtifact).toHaveBeenCalledTimes(1);
  expect(vi.mocked(saveArtifact).mock.calls[0][1].payload).toMatchObject({ text: expect.stringContaining(fixed) });
});

it("shares exact document understanding across quiz and summary with independent signed operations", async () => {
  vi.stubEnv("NVIDIA_API_KEY", "test-key-only");
  vi.stubEnv("SESSION_SECRET", Buffer.alloc(32, 7).toString("base64"));
  const maps = new Map<string, SignedMap>();
  vi.mocked(getMap).mockImplementation(async (_token, name) => maps.get(name) || null);
  vi.mocked(saveMap).mockImplementation(async (_token, name, map) => { maps.set(name, structuredClone(map)); });
  const principal = { sub: "alice", accessToken: "alice-token" };
  const section = { id: "section-1", title: "Hai điều kiện cấu tạo", startPage: 1, endPage: 2, source: "heading" as const };
  const p1 = "Men phủ ngoài thân răng.";
  const p2 = "Ngà nằm dưới men và bao quanh khoang tủy.";
  const text = `Page 1\n${p1}\n\nPage 2\n${p2}`;
  const semantic = { operationId: "12345678-1234-1234-1234-123456789abc",
    documentId: "file12345678", sourceMd5: "a".repeat(32), groupIndex: 0, startPage: 1, endPage: 2, text, section };
  const model = vi.fn().mockResolvedValueOnce(Response.json({ choices: [{ finish_reason: "stop", message: {
    content: JSON.stringify({ targets: [{ p: 1, e: p1, k: "Quan hệ giữa men và ngà", q: "Phân biệt vị trí các mô răng",
      i: "compare", s: [{ p: 2, e: p2 }] }] }),
  } }] }));
  vi.stubGlobal("fetch", model);
  const understood = await prepareSemantic(principal, semantic);
  const refs = sourceEvidence(text).anchors.filter((anchor) => !anchor.marker).map((anchor) => anchor.id).join(";");
  model.mockResolvedValueOnce(Response.json({ choices: [{ finish_reason: "stop", message: {
    content: JSON.stringify({ questions: [{ question: "Men và ngà nằm ở vị trí nào trong thân răng?",
      options: [{ text: "Men ở ngoài, ngà quanh tủy", correct: true, why: "Đủ hai quan hệ trong nguồn." },
        { text: "Ngà nằm ngoài men", correct: false, why: "Ngà nằm dưới men." },
        { text: "Men bao quanh khoang tủy", correct: false, why: "Ngà bao quanh khoang tủy." }],
      explanation: "Men phủ bên ngoài. Ngà nằm dưới men và bao quanh khoang tủy.",
      evidence: refs, target: understood.understanding.targets[0].id }] }),
  } }] }));
  const input: ChunkInput = { ...semantic, kind: "quiz", chunkIndex: 0, chunkCount: 1, pageCount: 2,
    requestedCount: 0, emptyPages: [], semanticRef: understood.ref, assessmentWorkVersion: ASSESSMENT_WORK_VERSION };
  const result = await processChunk(principal, input);
  if ("pending" in result) throw Error("Expected signed map");
  expect(result.map.questions?.[0]).toMatchObject({ objectiveId: understood.understanding.targets[0].id, startPage: 1, endPage: 2 });
  expect(await processChunk(principal, input)).toEqual(result);
  maps.clear();
  expect(await processChunk(principal, input)).toEqual(result);
  await expect(processChunk(principal, { ...input, text: text.replace("dưới", "trên") }))
    .rejects.toMatchObject({ status: 502 });
  await expect(processChunk({ sub: "bob", accessToken: "bob-token" }, input)).rejects.toMatchObject({ status: 409 });
  expect(model).toHaveBeenCalledTimes(2);
  await finalize(principal, { ...input, maps: [JSON.parse(JSON.stringify(result))] });
  expect(vi.mocked(saveArtifact).mock.calls[0][1]).toMatchObject({ completion: "complete",
    assessedObjectiveIds: [understood.understanding.targets[0].id], coveredThroughPage: 2 });

  const summaryOperation = { ...semantic, kind: "summary" as const, operationId: "01234567-1234-1234-1234-123456789abc" };
  const summaryContext = await prepareSemantic(principal, summaryOperation);
  expect(summaryContext).toMatchObject({ reused: true, understanding: understood.understanding });
  expect(summaryContext.ref).not.toBe(understood.ref);
  const summary: ChunkInput = { ...summaryOperation, chunkIndex: 0, chunkCount: 1, pageCount: 2,
    requestedCount: 0, emptyPages: [], semanticRef: summaryContext.ref, summaryWorkVersion: SUMMARY_WORK_VERSION,
    summaryProfile: "medical", wordTarget: 65 };
  await expect(processChunk(principal, { ...summary, semanticRef: understood.ref })).rejects.toMatchObject({ status: 409 });
  const body = "Men phủ ngoài thân răng. Ngà ở dưới men và bao quanh khoang tủy.";
  model.mockResolvedValueOnce(Response.json({ choices: [{ finish_reason: "stop", message: {
    content: JSON.stringify({ blocks: [{ heading: "Cấu tạo thân răng", text: body, sources: ["p1b1", "p2b1"] }] }),
  } }] }));
  const digest = await processChunk(principal, summary);
  if ("pending" in digest) throw Error("Expected signed summary");
  expect(digest.map.summaryBlocks?.[0]).toMatchObject({ text: body,
    sources: [{ page: 1, blockId: "p1b1" }, { page: 2, blockId: "p2b1" }] });
  expect(JSON.parse(model.mock.calls.at(-1)![1].body).messages[1].content)
    .toContain(understood.understanding.targets[0].concept);
  maps.clear();
  expect(await processChunk(principal, summary)).toEqual(digest);
  expect(model).toHaveBeenCalledTimes(3);
  await finalize(principal, { ...summary, maps: [JSON.parse(JSON.stringify(digest))] });
  expect(vi.mocked(saveArtifact).mock.calls.at(-1)?.[1]).toMatchObject({ completion: "complete",
    payload: { text: expect.stringContaining(body), studySections: [{ sectionId: section.id, blocks: digest.map.summaryBlocks }] } });
});

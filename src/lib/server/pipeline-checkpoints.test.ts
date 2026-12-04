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

function mockDriveMaps() {
  const maps = new Map<string, SignedMap>();
  vi.stubEnv("NVIDIA_API_KEY", "test-key-only");
  vi.stubEnv("SESSION_SECRET", Buffer.alloc(32, 7).toString("base64"));
  vi.mocked(getMap).mockImplementation(async (_token, name) => maps.get(name) || null);
  vi.mocked(saveMap).mockImplementation(async (_token, name, map) => { maps.set(name, structuredClone(map)); });
  return { sub: "alice", accessToken: "alice-token" };
}

const modelReply = (value: unknown, finish = "stop") =>
  Response.json({ choices: [{ finish_reason: finish, message: { content: JSON.stringify(value) } }] });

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
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 31 * 60_000);
  const summaryContext = await prepareSemantic(principal, summaryOperation).finally(() => clock.mockRestore());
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

it("reopens only the unfinished quiz brief, keeps saved items and promotes the same operation", async () => {
  const principal = mockDriveMaps();
  const section = { id: "section-1", title: "Điều kiện phép đo", source: "heading" as const, startPage: 1, endPage: 2 };
  const first = "Mẫu A được giữ kín trong bước đo và được kiểm tra sau đó.";
  const second = "Mẫu B chỉ được mở ở bước đối chiếu, trước khi ghi kết quả.";
  const text = `Page 1\n${first}\n\nPage 2\n${second}`;
  const semantic = { operationId: "00000000-0000-4000-8000-000000000010", documentId: "repair-quiz-pdf",
    sourceMd5: "a".repeat(32), groupIndex: 0, section, startPage: 1, endPage: 2, text };
  const targets = Array.from({ length: 18 }, (_, i) => ({ p: i < 9 ? 1 : 2, e: i < 9 ? first : second,
    k: `Quan hệ ${i + 1}`, q: `Phân biệt điều kiện ${i + 1}` }));
  const fetch = vi.fn().mockResolvedValueOnce(modelReply({ targets }));
  vi.stubGlobal("fetch", fetch);
  const { ref } = await prepareSemantic(principal, semantic);
  const draft = (question: string) => ({ question, options: [{ text: "Trước khi ghi", correct: true, why: "Phù hợp trình tự." },
    { text: "Sau khi ghi", correct: false, why: "Đảo trình tự." }, { text: "Khi đọc kết quả", correct: false, why: "Khác bước." }],
    explanation: "Phân biệt các bước theo mô tả.", evidence: "E1" });
  fetch.mockImplementation(async (_url, init) => {
    const prompt = JSON.parse(init.body).messages[1].content;
    return prompt.includes("trang 1–1") ? modelReply({ questions: [draft("Kiểm tra mẫu A ở bước nào?")] }) :
      modelReply({ questions: [] }, "length");
  });
  const input: ChunkInput = { ...semantic, kind: "quiz", chunkIndex: 0, chunkCount: 1, pageCount: 2,
    requestedCount: 0, emptyPages: [], semanticRef: ref, assessmentWorkVersion: ASSESSMENT_WORK_VERSION };
  const partial = await processChunk(principal, input);
  if ("pending" in partial) throw Error("Expected signed partial");
  expect(partial.map.retryWork).toHaveLength(1);
  expect(partial.map.questions).toHaveLength(1);
  await finalize(principal, { ...input, maps: [partial] });
  expect(vi.mocked(saveArtifact).mock.calls.at(-1)?.[1]).toMatchObject({ completion: "partial", resumable: true });
  const partialKey = vi.mocked(saveArtifact).mock.calls.at(-1)?.[2];
  expect(partialKey).toContain(":partial:1:");
  expect(await processChunk(principal, input)).toEqual(partial);
  expect(fetch).toHaveBeenCalledTimes(3);

  const resume = { ...input, resumeId: "00000000-0000-4000-8000-000000000011" };
  fetch.mockResolvedValueOnce(modelReply({ questions: [draft("Mẫu B được mở lúc nào?")] }, "length"));
  const revised = await processChunk(principal, resume);
  if ("pending" in revised) throw Error("Expected signed revised partial");
  expect(revised.map.questions).toHaveLength(2);
  expect(revised.map.segmentStatus).toBe("partial");
  expect(await processChunk(principal, resume)).toEqual(revised);
  expect(fetch).toHaveBeenCalledTimes(4);
  expect(JSON.parse(fetch.mock.calls.at(-1)![1].body).messages[1].content).toContain("trang 2–2");
  await finalize(principal, { ...input, maps: [revised] });
  expect(vi.mocked(saveArtifact).mock.calls.at(-1)?.[2]).not.toBe(partialKey);

  fetch.mockResolvedValueOnce(modelReply({ questions: [] }));
  const complete = await processChunk(principal, { ...resume, resumeId: "00000000-0000-4000-8000-000000000012" });
  if ("pending" in complete) throw Error("Expected signed complete map");
  expect(complete.map.questions).toEqual(revised.map.questions);
  expect(complete.map.retryWork).toEqual([]);
  expect(fetch).toHaveBeenCalledTimes(5);
  await finalize(principal, { ...input, maps: [complete] });
  expect(vi.mocked(saveArtifact).mock.calls.at(-1)?.[1]).toMatchObject({ completion: "complete" });
  expect(vi.mocked(saveArtifact).mock.calls.at(-1)?.[2]).toBe(input.operationId);
});

it("adds the missing summary paragraph without replacing accepted passages", async () => {
  const principal = mockDriveMaps();
  const first = "Một phép đo dùng mẫu kín để hạn chế ảnh hưởng của môi trường.";
  const second = "Mẫu đông có cách xử lý riêng trước khi áp dụng phép đo.";
  const text = `Page 1\n${first}\n\nPage 2\n${second}`;
  const section = { id: "section-1", title: "Phạm vi của phép đo", source: "heading" as const, startPage: 1, endPage: 2 };
  const semantic = { operationId: "00000000-0000-4000-8000-000000000020", documentId: "repair-summary-pdf",
    sourceMd5: "a".repeat(32), kind: "summary" as const, groupIndex: 0, section, startPage: 1, endPage: 2, text };
  const fetch = vi.fn().mockResolvedValueOnce(modelReply({ targets: [{ p: 1, e: first, k: "Phép đo", r: "Dùng mẫu kín",
    c: "Mẫu đông được xử lý riêng", q: "Phân biệt điều kiện áp dụng", s: [{ p: 2, e: second }] }] }));
  vi.stubGlobal("fetch", fetch);
  const { ref } = await prepareSemantic(principal, semantic);
  const input: ChunkInput = { ...semantic, chunkIndex: 0, chunkCount: 1, pageCount: 2, requestedCount: 0, emptyPages: [],
    semanticRef: ref, summaryWorkVersion: SUMMARY_WORK_VERSION, summaryProfile: "academic", wordTarget: 100 };
  fetch.mockResolvedValueOnce(modelReply({ blocks: [{ text: first, sources: ["p1b1"] }, { text: second, sources: ["p9b1"] }] }));
  const partial = await processChunk(principal, input);
  if ("pending" in partial) throw Error("Expected partial summary");
  expect(partial.map.summaryBlocks).toHaveLength(1);
  expect(await processChunk(principal, input)).toEqual(partial);
  expect(fetch).toHaveBeenCalledTimes(2);
  fetch.mockResolvedValueOnce(modelReply({ blocks: [{ text: second, sources: ["p2b1"] }] }));
  const request = { ...input, resumeId: "00000000-0000-4000-8000-000000000021" };
  const complete = await processChunk(principal, request);
  if ("pending" in complete) throw Error("Expected complete summary");
  expect(complete.map.summaryBlocks?.map((block) => block.text)).toEqual([first, second]);
  expect(complete.map.retryWork).toEqual([]);
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(JSON.parse(fetch.mock.calls.at(-1)![1].body).messages[1].content).toContain("<prior_summary>");
  await finalize(principal, { ...input, maps: [complete] });
  expect(vi.mocked(saveArtifact).mock.calls.at(-1)?.[1]).toMatchObject({ completion: "complete" });
});

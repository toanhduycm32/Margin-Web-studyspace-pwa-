import { afterEach, describe, expect, it, vi } from "vitest";
import type { QuizQuestionV2, SignedMap } from "@/lib/shared/types";
import { signMap, verifyMap } from "./crypto";
import { processChunk, type ChunkInput } from "./pipeline";
import { getMap, saveMap } from "./store";
import { generateModelQuestions } from "./model-centric-generation";
import { loadSemantic } from "./semantic-understanding";

const saved = vi.hoisted(() => new Map<string, SignedMap>());
vi.mock("./store", () => ({
  generationOperation: vi.fn(async () => ({ startedAt: "2026-11-27T01:00:00.000Z" })),
  getDocumentRecord: vi.fn(async () => ({})), checkedPdf: vi.fn(async () => ({ md5Checksum: "a".repeat(32) })),
  getMap: vi.fn(async (_token: string, name: string) => saved.get(name) || null),
  saveMap: vi.fn(async (_token: string, name: string, item: SignedMap) => { saved.set(name, structuredClone(item)); }),
  saveArtifact: vi.fn(),
}));
vi.mock("./ai-admission", () => ({ withAiAdmission: async (_principal: unknown, fn: (reserve: () => Promise<void>) => unknown) => fn(async () => {}) }));
vi.mock("./model-centric-generation", () => ({ generateModelQuestions: vi.fn(), generateModelSummary: vi.fn() }));
vi.mock("./nvidia", () => ({ modelName: () => "minimaxai/minimax-m3.1-flash" }));
vi.mock("./semantic-understanding", () => ({ loadSemantic: vi.fn(async () => ({
  schema: 1, sectionTitle: "Foundations", startPage: 1, endPage: 1,
  targets: [], limitations: [],
})) }));
vi.mock("./checkpoint-store", () => ({ driveCheckpointStore: () => ({ read: async () => null, write: async () => {} }) }));

const question: QuizQuestionV2 = { id: "1-1-1", responseType: "single_best", selectionCount: null,
  questionFamily: "conceptual", cognitiveDemand: "understand", difficulty: "intermediate",
  question: "Điều kiện nào được nguồn mô tả?", options: ["Đúng", "Sai", "Sai khác"],
  correctOptionIds: [0], explanation: "Nguồn nêu điều kiện này.",
  optionExplanations: ["Đúng", "Sai", "Sai"], sourceExcerpt: "The source describes important diagnostic principles.",
  startPage: 1, endPage: 1 };
const input: ChunkInput = { kind: "quiz", operationId: "12345678-1234-1234-1234-123456789abc",
  documentId: "file12345678", sourceMd5: "a".repeat(32), chunkIndex: 0, chunkCount: 1,
  startPage: 1, endPage: 1, pageCount: 1, requestedCount: 2, emptyPages: [],
  text: "The source describes important diagnostic principles, their conditions, limitations and applications.",
  section: { id: "section-1", title: "Foundations", startPage: 1, endPage: 1, source: "heading" },
  plannedFormats: ["select_all", "select_n"], plannedFamilies: [], evidenceMode: "pdf" };

afterEach(() => { saved.clear(); vi.clearAllMocks(); vi.unstubAllEnvs(); });

describe("model-centric signed section recovery", () => {
  it("accepts the hashed semantic reference produced by the preparation step", async () => {
    vi.stubEnv("SESSION_SECRET", Buffer.alloc(32, 4).toString("base64"));
    vi.mocked(generateModelQuestions).mockResolvedValue({ questions: [question], omitted: 0 });
    const ref = `semantic-${input.operationId}-0-${"b".repeat(20)}.json`;
    const result = await processChunk({ sub: "alice", accessToken: "alice-token" },
      { ...input, semanticRef: ref });
    if ("pending" in result) throw Error("Expected saved map");
    expect(loadSemantic).toHaveBeenCalledWith(expect.anything(), ref, expect.objectContaining({
      operationId: input.operationId, documentId: input.documentId }));
    expect(result.map.questions).toHaveLength(1);
  });
  it("keeps an accepted one-question group without another model call and rejects a different account", async () => {
    vi.stubEnv("SESSION_SECRET", Buffer.alloc(32, 4).toString("base64"));
    vi.mocked(generateModelQuestions).mockResolvedValue({ questions: [question], omitted: 0 });
    const principal = { sub: "alice", accessToken: "alice-token" };
    const first = await processChunk(principal, input);
    if ("pending" in first) throw Error("Expected saved map");
    expect(first.map.questions).toHaveLength(1);
    expect(first.map.planningLimitations).toEqual([]);
    expect(first.map.segmentStatus).not.toBe("partial");
    expect(verifyMap(first.map, first.signature)).toBe(true);
    expect(await processChunk(principal, input)).toEqual(first);
    expect(generateModelQuestions).toHaveBeenCalledTimes(1);
    const stored = [...saved.values()][0];
    stored.map.subject = "bob"; stored.signature = signMap(stored.map);
    await expect(processChunk(principal, input)).rejects.toThrow("integrity validation");
  });

  it("binds neighboring PDF context to the map without changing its core text hash", async () => {
    vi.stubEnv("SESSION_SECRET", Buffer.alloc(32, 4).toString("base64"));
    vi.mocked(generateModelQuestions).mockResolvedValue({ questions: [question], omitted: 0 });
    const principal = { sub: "alice", accessToken: "alice-token" };
    const contextual: ChunkInput = { ...input, text: `Page 2\n${input.text}`, startPage: 2, endPage: 2,
      pageCount: 3, chunkIndex: 1, chunkCount: 3, section: { ...input.section, endPage: 3 },
      boundaryContext: { before: { page: 1, text: "A necessary preceding condition." } } };
    const first = await processChunk(principal, contextual);
    const changed = await processChunk(principal, { ...contextual,
      boundaryContext: { before: { page: 1, text: "A materially changed condition." } } });
    if ("pending" in first || "pending" in changed) throw Error("Expected saved maps");
    expect(first.map.boundaryContextHash).not.toBe(changed.map.boundaryContextHash);
    expect(first.map.textHash).toBe(changed.map.textHash);
    expect(vi.mocked(generateModelQuestions).mock.calls[0][0]).toContain("A necessary preceding condition.");
    expect(generateModelQuestions).toHaveBeenCalledTimes(2);
    const names = [...saved.keys()];
    saved.set(names.at(-1)!, first);
    await expect(processChunk(principal, { ...contextual,
      boundaryContext: { before: { page: 1, text: "A materially changed condition." } } }))
      .rejects.toThrow("integrity validation");
    expect(getMap).toHaveBeenCalled();
    expect(saveMap).toHaveBeenCalledTimes(2);
  });

  it("does not invoke the model for excluded pages", async () => {
    vi.stubEnv("SESSION_SECRET", Buffer.alloc(32, 4).toString("base64"));
    const result = await processChunk({ sub: "alice", accessToken: "alice-token" },
      { ...input, excluded: true, plannedFormats: [], plannedFamilies: [] });
    if ("pending" in result) throw Error("Expected saved map");
    expect(result.map.questions).toEqual([]);
    expect(generateModelQuestions).not.toHaveBeenCalled();
  });
});

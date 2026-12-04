import { afterEach, describe, expect, it, vi } from "vitest";
import { signMap } from "./crypto";
import { STUDY_RULE_VERSION } from "@/lib/shared/study-rules";
import { saveArtifact } from "./store";
import type { MapRecord } from "@/lib/shared/types";

const checkpoints = vi.hoisted(() => new Map<string, { content: string }>());
vi.mock("./checkpoint-store", () => ({ driveCheckpointStore: (principal: { sub: string }, name: string) => ({
  read: async (key: string) => checkpoints.get(`${principal.sub}:${name}:${key}`) || null,
  write: async (key: string, value: { content: string }) => { checkpoints.set(`${principal.sub}:${name}:${key}`, value); },
}) }));

vi.mock("./store", () => ({
  generationOperation: vi.fn(async () => ({ startedAt: "2026-11-27T01:00:00.000Z" })),
  getDocumentRecord: vi.fn(async () => ({ record: { schema: 1 }, meta: { id: "record12345678" } })),
  checkedPdf: vi.fn(async () => ({ md5Checksum: "a".repeat(32) })),
  saveArtifact: vi.fn(), getMap: vi.fn(), saveMap: vi.fn(),
}));

afterEach(() => { vi.unstubAllEnvs(); checkpoints.clear(); });

describe("tenant-bound whole-PDF processing", () => {
  it("unions boundary selections once within their lesson while keeping contiguous owned coverage", async () => {
    vi.stubEnv("SESSION_SECRET", Buffer.alloc(32, 4).toString("base64"));
    const { finalize } = await import("./pipeline");
    const base = { operationId: "12345678-1234-1234-1234-123456789abc", schema: 3 as const, subject: "sub-alice", kind: "summary" as const,
      documentId: "file12345678", sourceMd5: "a".repeat(32), chunkCount: 2, pageCount: 2,
      requestedCount: 0, textHash: "b".repeat(64), emptyPages: [], ruleVersion: STUDY_RULE_VERSION,
      summaryProfile: "medical", wordTarget: 180,
      section: { id: "section-1", title: "Sâu ngà", startPage: 1, endPage: 2, source: "heading" as const } };
    const blocks = [{ heading: "Sâu ngà sâu", headingLocation: { page: 1, line: 1 }, passages: [{
      text: "Tổn thương từ 2mm trở lên chưa hở tuỷ là sâu ngà sâu.", spans: [
        { page: 1, fromLine: 2, lines: ["Tổn thương từ 2mm trở lên chưa hở"] }, { page: 2, fromLine: 1, lines: ["tuỷ là sâu ngà sâu."] },
      ],
    }] }];
    const maps: MapRecord[] = [0, 1].map((index) => ({ ...base, chunkIndex: index, startPage: index + 1, endPage: index + 1,
      boundaryContextHash: String(index).repeat(64), digest: "Legacy digest must not duplicate selected source.", summarySelections: blocks }));
    const principal = { sub: "sub-alice", accessToken: "alice-token" };
    const signedMaps = maps.map((map) => ({ map, signature: signMap(map) }));
    const request = { kind: "summary" as const, operationId: base.operationId, documentId: base.documentId,
      sourceMd5: base.sourceMd5, requestedCount: 0, summaryProfile: "medical" as const, maps: signedMaps };
    await finalize(principal, request);
    const text = (vi.mocked(saveArtifact).mock.calls.at(-1)![1].payload as { text: string }).text;
    expect(text.match(/tuỷ là sâu ngà sâu/g)).toHaveLength(1);
    expect(text).toContain("2mm trở lên chưa hở\ntuỷ");
    expect(text).not.toContain("Legacy digest");
  });
  it("rejects Alice's signed digest even when Bob can open an identical shared PDF", async () => {
    vi.stubEnv("SESSION_SECRET", Buffer.alloc(32, 4).toString("base64"));
    const { finalize } = await import("./pipeline");
    const map: MapRecord = { schema: 2, subject: "sub-alice", kind: "summary",
      documentId: "file12345678", sourceMd5: "a".repeat(32), chunkIndex: 0, chunkCount: 1,
      startPage: 1, endPage: 1, pageCount: 1, requestedCount: 0, textHash: "b".repeat(64),
      emptyPages: [], digest: "A source-backed digest about the shared PDF." };
    await expect(finalize({ sub: "sub-bob", accessToken: "bob-token" }, {
      kind: "summary", operationId: "12345678-1234-1234-1234-123456789abc",
      documentId: map.documentId, sourceMd5: map.sourceMd5,
      requestedCount: 0, summaryProfile: "academic", maps: [{ map, signature: signMap(map) }],
    })).rejects.toMatchObject({ status: 400 });
  });
  it("assembles ordered section summaries without a truncating final model call", async () => {
    vi.stubEnv("SESSION_SECRET", Buffer.alloc(32, 4).toString("base64"));
    const { finalize } = await import("./pipeline");
    const base = { operationId: "12345678-1234-1234-1234-123456789abc", schema: 3 as const, subject: "sub-alice", kind: "summary" as const,
      documentId: "file12345678", sourceMd5: "a".repeat(32), chunkCount: 2, pageCount: 4,
      requestedCount: 0, textHash: "b".repeat(64), emptyPages: [], ruleVersion: STUDY_RULE_VERSION,
      summaryProfile: "academic", wordTarget: 180 };
    const first: MapRecord = { ...base, chunkIndex: 0, startPage: 1, endPage: 2,
      section: { id: "section-1", title: "Chapter 1 Foundations", startPage: 1, endPage: 2, source: "outline" },
      digest: "The first chapter introduces the core concepts and their necessary assumptions." };
    const second: MapRecord = { ...base, chunkIndex: 1, startPage: 3, endPage: 4,
      section: { id: "section-2", title: "Chapter 2 Applications", startPage: 3, endPage: 4, source: "outline" },
      digest: "The later chapter applies those concepts and states their important limits." };
    await finalize({ sub: "sub-alice", accessToken: "alice-token" }, {
      kind: "summary", operationId: "12345678-1234-1234-1234-123456789abc", documentId: base.documentId,
      sourceMd5: base.sourceMd5, requestedCount: 0, summaryProfile: "academic",
      maps: [second, first].map((map) => ({ map, signature: signMap(map) })),
    });
    const artifact = vi.mocked(saveArtifact).mock.calls.at(-1)![1];
    expect((artifact.payload as { text: string }).text).toContain("Chapter 1 Foundations");
    expect((artifact.payload as { text: string }).text.indexOf("Chapter 1")).toBeLessThan(
      (artifact.payload as { text: string }).text.indexOf("Chapter 2"));
    expect(artifact.sections).toHaveLength(2);
  });
  it("completes a processed quiz when its flexible question target is missed", async () => {
    vi.stubEnv("SESSION_SECRET", Buffer.alloc(32, 4).toString("base64"));
    const { finalize } = await import("./pipeline");
    const map: MapRecord = { operationId: "12345678-1234-1234-1234-123456789abc", schema: 3,
      subject: "sub-alice", kind: "quiz", documentId: "file12345678", sourceMd5: "a".repeat(32),
      chunkIndex: 0, chunkCount: 1, startPage: 1, endPage: 1, pageCount: 1, requestedCount: 2,
      textHash: "b".repeat(64), emptyPages: [], ruleVersion: STUDY_RULE_VERSION,
      section: { id: "section-1", title: "Mô răng", startPage: 1, endPage: 1, source: "heading" },
      questions: [{ id: "1-1-1", responseType: "single_best", selectionCount: null,
        questionFamily: "conceptual", cognitiveDemand: "understand", difficulty: "intermediate",
        question: "Mô nào phủ ngoài thân răng?", options: ["Men", "Ngà", "Tủy"], correctOptionIds: [0],
        explanation: "Men phủ ngoài thân răng.", optionExplanations: ["Đúng", "Ngà nằm dưới men", "Tủy nằm sâu"],
        sourceExcerpt: "Men phủ ngoài thân răng.", startPage: 1, endPage: 1, sectionId: "section-1" }] };
    await finalize({ sub: "sub-alice", accessToken: "alice-token" }, {
      kind: "quiz", operationId: map.operationId!, documentId: map.documentId, sourceMd5: map.sourceMd5,
      requestedCount: 2, maps: [{ map, signature: signMap(map) }],
    });
    const artifact = vi.mocked(saveArtifact).mock.calls.at(-1)![1];
    expect(artifact.completion).toBe("complete");
    expect(artifact.requestedQuestionCount).toBe(2);
    expect((artifact.payload as { questions: unknown[] }).questions).toHaveLength(1);
  });
  it("publishes a truthful prefix after an interrupted book without claiming all pages", async () => {
    vi.stubEnv("SESSION_SECRET", Buffer.alloc(32, 4).toString("base64"));
    const { finalize } = await import("./pipeline");
    const map: MapRecord = { operationId: "12345678-1234-1234-1234-123456789abc", schema: 3,
      subject: "sub-alice", kind: "summary", documentId: "file12345678", sourceMd5: "a".repeat(32),
      chunkIndex: 0, chunkCount: 2, startPage: 1, endPage: 1, pageCount: 2, requestedCount: 0,
      textHash: "b".repeat(64), emptyPages: [], ruleVersion: STUDY_RULE_VERSION, summaryProfile: "medical",
      section: { id: "section-1", title: "Mô răng", startPage: 1, endPage: 2, source: "heading" },
      digest: "Men phủ ngoài thân răng. Ngà nằm dưới men và bao quanh khoang tủy." };
    const request = { kind: "summary" as const, operationId: map.operationId!, documentId: map.documentId,
      sourceMd5: map.sourceMd5, requestedCount: 0, summaryProfile: "medical" as const,
      maps: [{ map, signature: signMap(map) }] };
    await expect(finalize({ sub: "sub-alice", accessToken: "alice-token" }, request))
      .rejects.toMatchObject({ status: 400 });
    await finalize({ sub: "sub-alice", accessToken: "alice-token" }, { ...request, partial: true });
    const artifact = vi.mocked(saveArtifact).mock.calls.at(-1)![1];
    expect(artifact).toMatchObject({ completion: "partial", coveredThroughPage: 1,
      plannedChunkCount: 2, pageCount: 2 });
    expect((artifact.payload as { text: string }).text).toContain("trang 1/2");
    expect(vi.mocked(saveArtifact).mock.calls.at(-1)![2]).toContain(":partial:1");
  });
  it("finalizes a segment after its response is serialized through JSON", async () => {
    vi.stubEnv("SESSION_SECRET", Buffer.alloc(32, 4).toString("base64"));
    const { processChunk, finalize } = await import("./pipeline");
    const principal = { sub: "sub-alice", accessToken: "alice-token" };
    const saved = new Map<string, { map: MapRecord; signature: string }>();
    const { getMap, saveMap } = await import("./store");
    vi.mocked(getMap).mockImplementation(async (_token, name) => saved.get(name) || null);
    vi.mocked(saveMap).mockImplementation(async (_token, name, item) => { saved.set(name, item); });
    const input = { kind: "summary" as const, operationId: "12345678-1234-1234-1234-123456789abc",
      documentId: "file12345678", sourceMd5: "a".repeat(32), chunkIndex: 0, chunkCount: 1,
      startPage: 1, endPage: 1, pageCount: 1, requestedCount: 0, emptyPages: [],
      text: "Page 1\nSmall source note.", summaryProfile: "academic" as const, wordTarget: 20,
      section: { id: "section-1", title: "Source note", startPage: 1, endPage: 1, source: "heading" as const } };
    const wire = JSON.parse(JSON.stringify(await processChunk(principal, input)));
    await finalize(principal, { kind: "summary", operationId: input.operationId, documentId: input.documentId,
      sourceMd5: input.sourceMd5, requestedCount: 0, summaryProfile: "academic", maps: [wire] });
    const artifact = vi.mocked(saveArtifact).mock.calls.at(-1)![1];
    expect((artifact.payload as { text: string }).text).toContain("quá ít chữ");
    expect(artifact.completion).toBe("partial");
    expect(artifact.resumable).toBe(false);
  });
});

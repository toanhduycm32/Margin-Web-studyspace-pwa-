import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ArtifactRecord, GenerationOperation } from "../shared/types";
import type { AppDataMeta } from "./google";

const drive = vi.hoisted(() => ({ files: new Map<string, Array<{ meta: AppDataMeta; value: unknown }>>(),
  failCreate: false, failDelete: false, failList: false, failRead: false, sequence: 0 }));
vi.mock("./google", () => ({
  findAppData: async (token: string, name: string) => drive.files.get(token)?.find((file) => file.meta.name === name)?.meta || null,
  readAppData: async (token: string, id: string) => {
    if (drive.failRead) throw new Error("Readback unavailable");
    return JSON.parse(JSON.stringify(drive.files.get(token)?.find((file) => file.meta.id === id)?.value ?? null));
  },
  listAppData: async (token: string, query: Record<string, unknown>) => {
    if (drive.failList) throw new Error("Drive temporarily unavailable");
    const files = (drive.files.get(token) || []).filter(({ meta }) =>
      ["kind", "documentId", "artifactId", "operationId"].every((key) => !query[key] || meta.appProperties?.[key] === query[key])).map(({ meta }) => meta);
    if (query.orderBy === "createdTime desc") files.sort((a, b) => (b.createdTime || "").localeCompare(a.createdTime || ""));
    return { files };
  },
  createAppData: async (token: string, name: string, value: unknown, properties: Record<string, string>) => {
    if (drive.failCreate) throw new Error("Write failed before acceptance");
    const meta = { id: `file00000000${++drive.sequence}`, name, createdTime: new Date().toISOString(), modifiedTime: new Date().toISOString(),
      appProperties: { app: "margin-v1", ...properties } };
    drive.files.set(token, [...drive.files.get(token) || [], { meta, value: structuredClone(value) }]);
    return meta;
  },
  deleteAppData: async (token: string, meta: AppDataMeta) => {
    if (drive.failDelete) throw new Error("Cleanup interrupted");
    drive.files.set(token, (drive.files.get(token) || []).filter((file) => file.meta.id !== meta.id));
  },
  driveFile: vi.fn(), updateAppData: vi.fn(),
}));
import { listArtifacts, readerLearningResources, saveArtifact, saveAttempt } from "./store";

beforeEach(() => { drive.files.clear(); drive.failCreate = false; drive.failDelete = false;
  drive.failList = false; drive.failRead = false; drive.sequence = 0; });
function artifact(kind: "summary" | "quiz", number: number, documentId = "document12345678") {
  const operationId = `00000000-0000-4000-8000-${String(number).padStart(12, "0")}`;
  return { operationId, data: { schema: 2, documentId, sourceMd5: "a".repeat(32), kind, ruleVersion: "test",
    model: "test", pageCount: 2, readablePages: 2, emptyPages: [], chunkCount: 1,
    generation: { operationId, startedAt: `2026-11-27T00:00:${String(number).padStart(2, "0")}.000Z` },
    payload: kind === "summary" ? { text: "Nội dung học tập." } : { questions: [] },
  } satisfies Omit<ArtifactRecord, "id" | "createdAt"> };
}
const save = (token: string, kind: "summary" | "quiz", number: number, documentId?: string) => {
  const item = artifact(kind, number, documentId); return saveArtifact(token, item.data, item.operationId);
};

it("discovers an earlier quiz checkpoint from the same Drive without browser state or a published quiz", async () => {
  function seedGeneration(token: string, subject: string, number: number, map: boolean) {
    const { operationId, data: { documentId, sourceMd5, generation: { startedAt } } } = artifact("quiz", number);
    const operation: GenerationOperation = { schema: 1, id: operationId, subject, documentId, sourceMd5, kind: "quiz", startedAt };
    const properties = { app: "margin-v1", documentId, sourceMd5, operationId };
    const records = [{ meta: { id: `generationFile${number}`, name: `generation-${operationId}.json`, createdTime: startedAt,
      appProperties: { ...properties, kind: "generation" } }, value: operation }];
    if (map) records.push({ meta: { id: `checkpointFile${number}`, name: `map-${number}.json`, createdTime: startedAt,
      appProperties: { ...properties, kind: "map" } }, value: operation });
    drive.files.set(token, [...drive.files.get(token) || [], ...records]);
    return operation;
  }

  const { id, documentId, sourceMd5 } = seedGeneration("A", "subject-a", 2, true);
  seedGeneration("A", "subject-a", 3, false);
  seedGeneration("A", "subject-b", 4, true);
  const other = seedGeneration("B", "subject-b", 5, true);
  const principal = { accessToken: "A", sub: "subject-a" };
  await expect(readerLearningResources(principal, documentId)).resolves.toEqual({ artifacts: [], recoverable: [{ id, kind: "quiz", sourceMd5 }] });
  await expect(readerLearningResources({ accessToken: "B", sub: "subject-b" }, documentId))
    .resolves.toEqual({ artifacts: [], recoverable: [{ id: other.id, kind: "quiz", sourceMd5 }] });

  const newer = await save("A", "quiz", 6);
  await expect(readerLearningResources(principal, documentId)).resolves.toMatchObject({ artifacts: [{ id: newer.id }], recoverable: [] });
});

describe("Drive artifact replacement", () => {
  it("confirms the existing artifact after a lost readback without publishing a second copy", async () => {
    drive.failRead = true;
    await expect(save("A", "summary", 1)).rejects.toThrow("Readback unavailable");
    const written = drive.files.get("A")![0].value as ArtifactRecord;
    drive.failRead = false;
    await expect(save("A", "summary", 1)).resolves.toMatchObject({ id: written.id, payload: written.payload });
    expect(drive.files.get("A")).toHaveLength(1);
  });
  it("keeps the current resource when the replacement write fails", async () => {
    const old = await save("A", "summary", 1);
    drive.failCreate = true;
    await expect(save("A", "summary", 2)).rejects.toThrow("Write failed");
    expect((await listArtifacts("A", old.documentId))[0].id).toBe(old.id);
  });
  it("shows the newest resource first while preserving earlier account-scoped versions", async () => {
    const old = await save("A", "summary", 1);
    const quiz = await save("A", "quiz", 2);
    const otherPdf = await save("A", "summary", 3, "otherpdf12345678");
    const otherUser = await save("B", "summary", 1);
    const newer = await save("A", "summary", 4);
    expect((await listArtifacts("A", old.documentId)).map((item) => item.id).sort()).toEqual([old.id, quiz.id, newer.id].sort());
    expect((await listArtifacts("B", otherUser.documentId))[0].id).toBe(otherUser.id);
    expect((await listArtifacts("A", otherPdf.documentId))[0].id).toBe(otherPdf.id);
  });
  it("rejects a delayed older operation and its replay without removing the newer one", async () => {
    const newer = await save("A", "summary", 5);
    await expect(save("A", "summary", 2)).rejects.toMatchObject({ status: 409 });
    await expect(save("A", "summary", 2)).rejects.toMatchObject({ status: 409 });
    expect((await listArtifacts("A", newer.documentId))[0].id).toBe(newer.id);
  });
  it("keeps durable history even if deletion is unavailable and replays idempotently", async () => {
    const old = await save("A", "summary", 1);
    drive.failDelete = true;
    const newer = await save("A", "summary", 2);
    expect((await listArtifacts("A", newer.documentId)).map((item) => item.id)).toEqual([newer.id, old.id]);
    expect(drive.files.get("A")).toHaveLength(2);
    drive.failDelete = false;
    expect((await save("A", "summary", 2)).id).toBe(newer.id);
    expect(drive.files.get("A")).toHaveLength(2);
  });
  it("refuses to replay an operation with changed content even when its size is unchanged", async () => {
    const summary = artifact("summary", 1);
    const publishedSummary = await saveArtifact("A", summary.data, summary.operationId);
    await expect(saveArtifact("A", { ...summary.data, payload: { text: "Một nội dung học tập khác." } },
      summary.operationId)).rejects.toMatchObject({ status: 409 });

    const quiz = artifact("quiz", 2);
    const question = { id: "q1", stem: "Original" };
    const first = { ...quiz.data, payload: { questions: [question] } } as typeof quiz.data;
    const publishedQuiz = await saveArtifact("A", first, quiz.operationId);
    const changed = { ...quiz.data, payload: { questions: [{ ...question, stem: "Revised" }] } } as typeof quiz.data;
    await expect(saveArtifact("A", changed, quiz.operationId)).rejects.toMatchObject({ status: 409 });
    expect((await saveArtifact("A", summary.data, summary.operationId)).id).toBe(publishedSummary.id);
    expect((await saveArtifact("A", first, quiz.operationId)).id).toBe(publishedQuiz.id);
  });
  it("does not report a successful write as failed when cleanup discovery is unavailable", async () => {
    drive.failList = true;
    const newer = await save("A", "summary", 2);
    drive.failList = false;
    expect((await listArtifacts("A", newer.documentId))[0].id).toBe(newer.id);
  });
  it("keeps an accepted complete resource while making a partial replacement available", async () => {
    const complete = await save("A", "summary", 1);
    const next = artifact("summary", 2);
    const partial = await saveArtifact("A", { ...next.data, completion: "partial" }, next.operationId);
    expect((await listArtifacts("A", complete.documentId)).map((item) => [item.id, item.completion])).toEqual([
      [complete.id, "complete"], [partial.id, "partial"],
    ]);
    expect(drive.files.get("A")!.filter((file) => file.meta.appProperties?.kind === "artifact")).toHaveLength(2);
  });
  it("promotes a later complete result from the same generation after a saved prefix", async () => {
    const old = await save("A", "summary", 1);
    const next = artifact("summary", 2);
    const partial = await saveArtifact("A", { ...next.data, completion: "partial", coveredThroughPage: 1 },
      `${next.operationId}:partial:1`);
    expect((await listArtifacts("A", old.documentId)).map((item) => item.id)).toEqual([old.id, partial.id]);
    const complete = await saveArtifact("A", next.data, next.operationId);
    expect((await listArtifacts("A", old.documentId)).map((item) => item.id)).toEqual([complete.id, old.id, partial.id]);
  });
  it("upgrades an older full-range partial that used the complete operation ID", async () => {
    const next = artifact("summary", 4);
    const partial = await saveArtifact("A", { ...next.data, completion: "partial", coveredThroughPage: 2 }, next.operationId);
    expect((await listArtifacts("A", next.data.documentId))[0].resumeOperationId).toBe(next.operationId);
    const result = { ...next.data, completion: "complete" as const, payload: { text: "Đã bổ sung ý còn thiếu." } };
    const complete = await saveArtifact("A", result, next.operationId);
    expect(complete.id).not.toBe(partial.id);
    expect(await saveArtifact("A", result, next.operationId)).toEqual(complete);
    expect((await listArtifacts("A", complete.documentId)).map((item) => [item.id, item.resumeOperationId]))
      .toEqual([[complete.id, undefined], [partial.id, undefined]]);
  });
  it("allows a saved partial quiz to keep its own progress until a complete replacement arrives", async () => {
    const old = await save("A", "quiz", 1);
    const next = artifact("quiz", 2);
    const partial = await saveArtifact("A", { ...next.data, completion: "partial" }, next.operationId);
    const attempt = { schema: 2 as const, artifactId: partial.id, documentId: partial.documentId,
      answers: [], score: 0, questionCount: 0 };
    await saveAttempt("A", attempt);
    expect((await listArtifacts("A", old.documentId)).map((item) => item.id)).toEqual([old.id, partial.id]);
    await save("A", "quiz", 3);
    await expect(saveAttempt("A", attempt)).resolves.toMatchObject({ artifactId: partial.id });
  });
  it("preserves attempts for previous quiz banks and unrelated documents", async () => {
    const old = await save("A", "quiz", 1);
    const oldAttempt = { schema: 2 as const, artifactId: old.id, documentId: old.documentId, answers: [], score: 0, questionCount: 0 };
    await saveAttempt("A", oldAttempt);
    const other = await save("A", "quiz", 2, "otherpdf12345678");
    const retained = await saveAttempt("A", { ...oldAttempt, artifactId: other.id, documentId: other.documentId });
    await save("A", "quiz", 3);
    const laterOldAttempt = await saveAttempt("A", oldAttempt);
    const attempts = drive.files.get("A")!.filter((file) => file.meta.appProperties?.kind === "attempt");
    expect(attempts).toHaveLength(3);
    expect(attempts.map((item) => (item.value as { id: string }).id)).toContain(retained.id);
    expect(attempts.map((item) => (item.value as { id: string }).id)).toContain(laterOldAttempt.id);
  });
});

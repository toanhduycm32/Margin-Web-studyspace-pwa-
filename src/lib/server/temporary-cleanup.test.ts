import { afterEach, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { cleanupPublishedOperations, cleanupCompletedOperation, clearQuizUnderstanding } from "./temporary-cleanup";
import { generationOperation, getArtifact } from "./store";
import { deleteTemporaryAppData, listAppData } from "./google";

vi.mock("./store", () => ({ generationOperation: vi.fn(), getArtifact: vi.fn() }));
vi.mock("./google", () => ({ deleteTemporaryAppData: vi.fn(), listAppData: vi.fn() }));
afterEach(() => vi.resetAllMocks());

const input = { artifactId: "11111111-1111-1111-1111-111111111111",
  operationId: "22222222-2222-2222-2222-222222222222", documentId: "pdf1",
  sourceMd5: "a".repeat(32) };

it("clears only recoverable semantic records of the authenticated quiz operation", async () => {
  const props = { operationId: input.operationId, documentId: input.documentId, sourceMd5: input.sourceMd5 };
  const name = `semantic-${input.operationId}-2-${"a".repeat(20)}.json`;
  const safe = { id: "safe-semantic", name, appProperties: { ...props, kind: "semantic-understanding" } };
  const orphan = { ...safe, id: "orphan-semantic", name: name.replace("-2-", "-3-") };
  const checkpoint = { id: "raw-model", name: `checkpoint-${createHash("sha256").update(name).digest("hex")}-response.json`,
    appProperties: { ...props, kind: "generation-checkpoint" } };
  const map = { id: "signed-map", name: "map", appProperties: { ...props, kind: "map" } };
  vi.mocked(generationOperation).mockResolvedValue({ schema: 1, kind: "quiz", subject: "alice", id: input.operationId,
    documentId: input.documentId, sourceMd5: input.sourceMd5, startedAt: "2026-12-05T00:00:00Z", understandingFormat: "source-spans-v1" });
  vi.mocked(listAppData).mockResolvedValueOnce({ files: [safe, orphan, checkpoint, map] })
    .mockResolvedValueOnce({ files: [orphan, checkpoint, map] });
  await expect(clearQuizUnderstanding({ sub: "alice", accessToken: "alice-token" }, props))
    .resolves.toEqual({ deleted: 1, failed: 0, remaining: 1 });
  expect(generationOperation).toHaveBeenCalledWith("alice", "alice-token", expect.objectContaining({ id: input.operationId, kind: "quiz" }));
  expect(deleteTemporaryAppData).toHaveBeenCalledExactlyOnceWith("alice-token", safe, props);
});

it("requires the exact completed Drive artifact before deleting temporary records", async () => {
  vi.mocked(getArtifact).mockResolvedValue({ completion: "partial", generation: { operationId: input.operationId },
    documentId: input.documentId, sourceMd5: input.sourceMd5, coveredThroughPage: 100,
    pageCount: 222 } as Awaited<ReturnType<typeof getArtifact>>);
  await expect(cleanupCompletedOperation("alice-token", input)).rejects.toThrow("hoàn chỉnh");
  expect(listAppData).not.toHaveBeenCalled();
  vi.mocked(getArtifact).mockResolvedValue({ completion: "complete", generation: { operationId: input.operationId },
    documentId: "other-pdf", sourceMd5: input.sourceMd5, coveredThroughPage: 222,
    pageCount: 222 } as Awaited<ReturnType<typeof getArtifact>>);
  await expect(cleanupCompletedOperation("alice-token", input)).rejects.toThrow("đúng PDF");
  expect(deleteTemporaryAppData).not.toHaveBeenCalled();
});

it("scopes cleanup to matching operation and leaves artifacts, attempts and other operations", async () => {
  vi.mocked(getArtifact).mockResolvedValue({ completion: "complete", generation: { operationId: input.operationId },
    documentId: input.documentId, sourceMd5: input.sourceMd5, coveredThroughPage: 222,
    pageCount: 222 } as Awaited<ReturnType<typeof getArtifact>>);
  const props = { app: "margin-v1", operationId: input.operationId,
    documentId: input.documentId, sourceMd5: input.sourceMd5 };
  vi.mocked(listAppData).mockResolvedValue({ files: [
    { id: "temporary_map_1", name: "map", appProperties: { ...props, kind: "map" } },
    { id: "semantic_1", name: "semantic", appProperties: { ...props, kind: "semantic-understanding" } },
    { id: "artifact_record_1", name: "artifact", appProperties: { ...props, kind: "artifact" } },
    { id: "other_operation_1", name: "map", appProperties: { ...props, kind: "map", operationId: "other" } },
  ] });
  const result = await cleanupCompletedOperation("alice-token", input);
  expect(result).toEqual({ deleted: 2, failed: 0 });
  expect(listAppData).toHaveBeenCalledWith("alice-token", expect.objectContaining({
    documentId: input.documentId, operationId: input.operationId }));
  expect(deleteTemporaryAppData).toHaveBeenCalledTimes(2);
  expect(vi.mocked(deleteTemporaryAppData).mock.calls.map((call) => call[1].id))
    .toEqual(["temporary_map_1", "semantic_1"]);
});

it("cleans a large confirmed operation in bounded batches, keeping its head through a retry", async () => {
  vi.mocked(getArtifact).mockResolvedValue({ completion: "complete", generation: { operationId: input.operationId },
    documentId: input.documentId, sourceMd5: input.sourceMd5, coveredThroughPage: 222,
    pageCount: 222 } as Awaited<ReturnType<typeof getArtifact>>);
  const shared = { app: "margin-v1", operationId: input.operationId,
    documentId: input.documentId, sourceMd5: input.sourceMd5 };
  const named = (id: string, kind: string) => ({ id, name: id, appProperties: { ...shared, kind } });
  const head = named("generation_head", "generation");
  const preserved = [named("artifact_keep", "artifact"), named("attempt_keep", "attempt")];
  let files = [head, ...preserved,
    ...Array.from({ length: 1001 }, (_, index) => named(`checkpoint_${index}`, "generation-checkpoint"))];
  vi.mocked(listAppData).mockImplementation(async (_token, query) => {
    const offset = Number(query?.pageToken || "0");
    const end = offset + (query?.pageSize ?? 100);
    return { files: files.slice(offset, end), ...(end < files.length ? { nextPageToken: String(end) } : {}) };
  });
  let failedOnce = false;
  vi.mocked(deleteTemporaryAppData).mockImplementation(async (_token, file) => {
    if (!failedOnce && file.id === "checkpoint_1") { failedOnce = true; throw new Error("Temporary failure"); }
    files = files.filter(({ id }) => id !== file.id);
  });
  expect(await cleanupCompletedOperation("alice-token", input)).toEqual({ deleted: 99, failed: 1, pending: true });
  expect(files).toContain(head);
  for (let batch = 0; batch < 9; batch++) {
    expect(await cleanupCompletedOperation("alice-token", input)).toEqual({ deleted: 100, failed: 0, pending: true });
    expect(files).toContain(head);
  }
  expect(await cleanupCompletedOperation("alice-token", input)).toEqual({ deleted: 3, failed: 0 });
  expect(files).toEqual(preserved);
});

it("retires a previously published operation and leaves an old resumable one alone", async () => {
  const pending = "33333333-3333-3333-3333-333333333333";
  const active = "44444444-4444-4444-4444-444444444444";
  const old = "2026-10-01T00:00:00Z";
  const metadata = (operationId: string, kind: string) => ({ app: "margin-v1", kind, operationId,
    documentId: input.documentId, sourceMd5: input.sourceMd5 });
  vi.mocked(getArtifact).mockResolvedValue({ completion: "complete", generation: { operationId: input.operationId },
    documentId: input.documentId, sourceMd5: input.sourceMd5, coveredThroughPage: 222,
    pageCount: 222 } as Awaited<ReturnType<typeof getArtifact>>);
  vi.mocked(listAppData).mockImplementation(async (_token, filter) => {
    if (filter?.kind === "generation") return { files: [pending, active, input.operationId].map((id) =>
      ({ id, name: "generation", modifiedTime: old, appProperties: metadata(id, "generation") })) };
    if (filter?.kind === "artifact") return { files: [
      { id: "complete-record", name: "complete", appProperties: { ...metadata(input.operationId, "artifact"), completion: "complete", artifactId: input.artifactId } },
      { id: "partial-record", name: "partial", appProperties: { ...metadata(pending, "artifact"), completion: "partial", artifactId: active } },
    ] };
    expect(filter?.operationId).toBe(input.operationId);
    return { files: [
      { id: "completed_checkpoints", name: "checkpoint", appProperties: metadata(input.operationId, "generation-checkpoint") },
      { id: "legacy_source_cache", name: "source-context", appProperties: metadata(input.operationId, "source-context") },
      { id: "pending_checkpoint", name: "checkpoint", appProperties: metadata(pending, "generation-checkpoint") },
    ] };
  });
  expect(await cleanupPublishedOperations("alice-token", input.documentId, active)).toEqual({ deleted: 1, failed: 0 });
  expect(getArtifact).toHaveBeenCalledExactlyOnceWith("alice-token", input.artifactId);
  expect(vi.mocked(deleteTemporaryAppData).mock.calls.map((call) => call[1].id)).toEqual(["completed_checkpoints"]);
});

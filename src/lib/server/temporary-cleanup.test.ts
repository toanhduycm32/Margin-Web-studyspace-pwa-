import { afterEach, expect, it, vi } from "vitest";
import { cleanupAbandonedOperations, cleanupCompletedOperation } from "./temporary-cleanup";
import { getArtifact } from "./store";
import { deleteTemporaryAppData, listAppData } from "./google";

vi.mock("./store", () => ({ getArtifact: vi.fn() }));
vi.mock("./google", () => ({ deleteTemporaryAppData: vi.fn(), listAppData: vi.fn() }));
afterEach(() => vi.resetAllMocks());

const input = { artifactId: "11111111-1111-1111-1111-111111111111",
  operationId: "22222222-2222-2222-2222-222222222222", documentId: "pdf1",
  sourceMd5: "a".repeat(32) };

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

it("expires only idle, account-scoped temporary operations and preserves recent work", async () => {
  const now = Date.parse("2026-12-01T00:00:00Z");
  const old = "2026-10-01T00:00:00Z";
  const fresh = "2026-11-30T00:00:00Z";
  const staleId = "33333333-3333-3333-3333-333333333333";
  const activeId = "44444444-4444-4444-4444-444444444444";
  const recentId = "55555555-5555-5555-5555-555555555555";
  const props = (operationId: string, kind: string) => ({ app: "margin-v1", kind,
    documentId: input.documentId, sourceMd5: input.sourceMd5, operationId });
  vi.mocked(listAppData).mockImplementation(async (_token, filter) => {
    if (filter?.kind === "generation") return { files: [
      { id: "stale_generation", name: "stale", modifiedTime: old, appProperties: props(staleId, "generation") },
      { id: "active_generation", name: "active", modifiedTime: old, appProperties: props(activeId, "generation") },
      { id: "recent_generation", name: "recent", modifiedTime: fresh, appProperties: props(recentId, "generation") },
    ] };
    return { files: [
      { id: "stale_generation", name: "stale", modifiedTime: old, appProperties: props(staleId, "generation") },
      { id: "stale_map", name: "map", modifiedTime: old, appProperties: props(staleId, "map") },
      { id: "stale_semantic", name: "semantic", modifiedTime: old,
        appProperties: props(staleId, "semantic-understanding") },
      { id: "old_artifact", name: "artifact", modifiedTime: old, appProperties: props(staleId, "artifact") },
      { id: "unrelated_map", name: "other", modifiedTime: old, appProperties: props(activeId, "map") },
    ] };
  });
  expect(await cleanupAbandonedOperations("alice-token", input.documentId, activeId, now))
    .toEqual({ deleted: 3, failed: 0 });
  expect(vi.mocked(deleteTemporaryAppData).mock.calls.map((call) => call[1].id))
    .toEqual(["stale_generation", "stale_map", "stale_semantic"]);
});

it("keeps an old operation when any checkpoint was updated recently", async () => {
  const now = Date.parse("2026-12-01T00:00:00Z");
  const operationId = "33333333-3333-3333-3333-333333333333";
  const props = (kind: string) => ({ app: "margin-v1", kind, documentId: input.documentId,
    sourceMd5: input.sourceMd5, operationId });
  vi.mocked(listAppData).mockImplementation(async (_token, filter) => filter?.kind === "generation"
    ? { files: [{ id: "old_operation", name: "old", modifiedTime: "2026-10-01T00:00:00Z", appProperties: props("generation") }] }
    : { files: [
      { id: "old_operation", name: "old", modifiedTime: "2026-10-01T00:00:00Z", appProperties: props("generation") },
      { id: "recent_checkpoint", name: "checkpoint", modifiedTime: "2026-11-30T00:00:00Z", appProperties: props("generation-checkpoint") },
    ] });
  expect(await cleanupAbandonedOperations("alice-token", input.documentId, input.operationId, now))
    .toEqual({ deleted: 0, failed: 0 });
  expect(deleteTemporaryAppData).not.toHaveBeenCalled();
});

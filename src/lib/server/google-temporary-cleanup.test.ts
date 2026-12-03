import { afterEach, expect, it, vi } from "vitest";
import { deleteTemporaryAppData, type AppDataMeta } from "./google";

afterEach(() => vi.unstubAllGlobals());

it("deletes a completed operation's semantic map while refusing another operation", async () => {
  const fetchMock = vi.fn(async (_url: RequestInfo | URL) => new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", fetchMock);
  const scope = { operationId: "11111111-1111-1111-1111-111111111111",
    documentId: "pdf-1", sourceMd5: "a".repeat(32) };
  const meta = { id: "semantic_record_123", name: "semantic.json", appProperties: {
    app: "margin-v1", kind: "semantic-understanding", ...scope } } as AppDataMeta;
  await deleteTemporaryAppData("test-access-token", meta, scope);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(String(fetchMock.mock.calls[0][0])).toContain("semantic_record_123");
  await expect(deleteTemporaryAppData("test-access-token", meta, { ...scope,
    operationId: "22222222-2222-2222-2222-222222222222" })).rejects.toThrow("không khớp");
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

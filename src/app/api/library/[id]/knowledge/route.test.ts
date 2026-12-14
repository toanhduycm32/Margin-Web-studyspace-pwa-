import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { indexKnowledge, loadKnowledge, pinKnowledge, relatedKnowledge } from "@/lib/server/knowledge-store";
import { composeKnowledge, reconcile } from "@/lib/server/chapter-knowledge";
import { cleanupCompletedOperation } from "@/lib/server/temporary-cleanup";
import { AppError } from "@/lib/server/errors";
import { POST } from "./route";

const owner = { sub: "owner-only", accessToken: "fake-only" };
const documentId = "documentA";
const sourceMd5 = "a".repeat(32);
const id = "a".repeat(36);
const source = { documentId, sourceMd5 };
const archived = new Map<string, { meta: { id: string; name: string; modifiedTime?: string; appProperties: Record<string, string> }; value: unknown }>();
const reads = vi.fn();
const withdrawn = new Set<string>();
const revised = new Set<string>();
const deleted = vi.fn();
vi.mock("@/lib/server/session", () => ({ withSession: (_req: Request, run: (principal: typeof owner) => unknown) => run(owner) }));
vi.mock("@/lib/server/store", () => ({
  getDocumentRecord: async (_: string, key: string) => { if (withdrawn.has(key)) throw new AppError(404, "missing"); },
  checkedPdf: async (_: string, key: string) => ({ name: "Học [[liên kết]] <script> ![x](http://invalid.test)",
    md5Checksum: revised.has(key) ? "b".repeat(32) : sourceMd5 }),
  getArtifact: async () => ({ ...source, generation: { operationId: id }, completion: "complete", coveredThroughPage: 1, pageCount: 1 }),
}));
vi.mock("@/lib/server/immutable-appdata", () => ({
  publishImmutableAppData: async (_: string, name: string, value: unknown, appProperties: Record<string, string>) => {
    const record = { meta: { id: name, name, appProperties }, value };
    if (archived.has(name)) expect(archived.get(name)).toEqual(record);
    archived.set(name, record);
    return value;
  },
}));
vi.mock("@/lib/server/google", () => ({
  listAppData: async () => ({ files: [...archived.values()].map(r => r.meta) }),
  findAppData: async (_: string, key: string) => archived.get(key)?.meta,
  readAppData: async (_: string, key: string) => { reads(key); return structuredClone(archived.get(key)?.value); },
  deleteTemporaryAppData: (...args: unknown[]) => deleted(...args),
}));
const mechanism = "Áp suất tăng khi nhiệt độ tăng trong điều kiện thể tích không đổi.";
const selection = (text = mechanism) => ({ witnesses: [{ page: 1, chapter: "Khí học", text }], pageCount: 1, candidates: 1, skipped: [] });
const send = (exportFile: boolean) => POST(new Request("http://localhost/knowledge", { method: "POST",
  body: JSON.stringify({ selection: selection(), sourceMd5, export: exportFile }) }), { params: Promise.resolve({ id: documentId }) });
beforeEach(() => {
  vi.stubEnv("SESSION_SECRET", Buffer.alloc(32, 1).toString("base64"));
  archived.clear(); revised.clear(); withdrawn.clear(); deleted.mockClear(); reads.mockClear();
});
afterEach(() => vi.unstubAllEnvs());

it("writes once, survives actual operation cleanup, privately downloads linked evidence with no raw account or executable links", async () => {
  const key = (await (await send(false)).json()).id;
  await indexKnowledge(owner, { ...source, documentId: "documentB" }, selection());
  const pin = await pinKnowledge(owner, source, key);
  expect(pin.peers).toHaveLength(1);
  await cleanupCompletedOperation(owner.accessToken, { ...source, artifactId: id, operationId: id });
  expect(deleted).not.toHaveBeenCalled();
  const { current, peers } = await loadKnowledge(owner, source, pin);
  expect(reconcile(current.units[0], peers[0].units[0])).toBe("support");
  const result = await send(true);
  expect(result.headers.get("content-disposition")).toContain(".md");
  const note = await result.text();
  expect(note).toContain(mechanism);
  expect(note).toContain("[[#K-" + peers[0].units[0].id);
  expect(note).toContain("### K-" + peers[0].units[0].id);
  expect(note).not.toMatch(/owner-only|fake-only|documentA|<script>|!\[x\]|\[\[liên kết/);
  expect(archived.size).toBe(2);
});

it("invalidates pinned interpretations on a withdrawal or revision, preserves another independent support and excludes unrelated readings", async () => {
  const { current } = await indexKnowledge(owner, source, selection());
  for (const doc of ["documentB", "documentC"]) await indexKnowledge(owner, { ...source, documentId: doc }, selection());
  await indexKnowledge(owner, { ...source, documentId: "documentD" }, selection("Nhiệt dung riêng phụ thuộc vào bản chất của vật liệu."));
  const pin = await pinKnowledge(owner, source, current.id);
  expect(pin.peers).toHaveLength(2);
  withdrawn.add("documentB");
  await expect(loadKnowledge(owner, source, pin)).rejects.toThrow();
  const peers = await relatedKnowledge(owner, current);
  expect(peers.map(p => p.documentId)).toEqual(["documentC"]);
  const scope = { text: mechanism, startPage: 1, endPage: 1, kind: "summary" as const };
  expect(composeKnowledge(current, peers, scope).prompt).toContain("Nguồn khác cùng ghi nhận");
  revised.add("documentC");
  expect(await relatedKnowledge(owner, current)).toEqual([]);
  revised.add(documentId);
  await expect(send(true)).rejects.toMatchObject({ code: "STALE_KNOWLEDGE" });
});

it("rejects cross-owner reuse, forged evidence, changed document and malformed pages", async () => {
  const { current } = await indexKnowledge(owner, source, selection());
  await expect(pinKnowledge({ ...owner, sub: "other" }, source, current.id)).rejects.toThrow();
  await expect(pinKnowledge(owner, { ...source, documentId: "documentB" }, current.id)).rejects.toThrow();
  await expect(indexKnowledge(owner, source, { ...selection(), skipped: [1] })).rejects.toThrow();
  const stored = [...archived.values()][0].value as { body: { units: { text: string }[] } };
  stored.body.units[0].text = "Invented generated claim, not original evidence.";
  await expect(pinKnowledge(owner, source, current.id)).rejects.toThrow();
});

it("reuses the signed interpretation only after current permission, revision and tenant checks", async () => {
  const { current } = await indexKnowledge(owner, source, selection());
  const record = [...archived.values()][0];
  record.meta.modifiedTime = "2026-12-01T00:00:00Z";
  const pin = { id: current.id, peers: [] };
  await loadKnowledge(owner, source, pin);
  await loadKnowledge(owner, source, pin);
  expect(reads).toHaveBeenCalledTimes(1);
  await expect(loadKnowledge({ ...owner, sub: "other" }, source, pin)).rejects.toThrow();
  expect(reads).toHaveBeenCalledTimes(2);
  withdrawn.add(documentId);
  await expect(loadKnowledge(owner, source, pin)).rejects.toThrow();
  withdrawn.clear();
  record.meta.modifiedTime = "2026-12-02T00:00:00Z";
  (record.value as { signature: string }).signature = "forged";
  await expect(loadKnowledge(owner, source, pin)).rejects.toThrow();
  expect(reads).toHaveBeenCalledTimes(3);
});

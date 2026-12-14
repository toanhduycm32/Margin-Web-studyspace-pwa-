import { afterEach, expect, it, vi } from "vitest";
import { publishImmutableAppData } from "./immutable-appdata";
import { deleteTemporaryAppData, type AppDataMeta } from "./google";
import { beginGeneration, generationOperation } from "./store";

const documentId = "document12345678", root = "reserved-root-123";
const item = { schema: 1, source: "Tài liệu chính", pages: [1, 2] };
const properties = { kind: "knowledge", documentId, knowledgeId: "concept", sourceMd5: "a".repeat(32) };
const publish = (value = item, name = "knowledge-concept.json") =>
  publishImmutableAppData("account-a", name, value, properties);

afterEach(() => vi.unstubAllGlobals());

// Exercise the real adapter, including multipart IDs, private space and 409 mapping.
function drive(legacy = false) {
  type Stored = { meta: AppDataMeta; body: unknown };
  const document = { id: "record-123", name: `document-${documentId}.json`, appProperties: {
    app: "margin-v1", kind: "document", documentId, ...(!legacy ? { publicationRoot: root } : {}),
  } };
  const files = new Map<string, Stored>();
  const state = { files, requests: [] as string[], ids: [] as string[], hideName: false, hideSlots: false,
    headFault: "" as "" | "before" | "after" | "hidden",
    hiddenRoot: false, fail: "" as "" | "before" | "after" | "corrupt" | "mismatched-id" | "duplicate-ids" };
  let serial = 0;
  vi.stubGlobal("fetch", vi.fn(async (url: URL | string, init: RequestInit = {}) => {
    const { pathname, searchParams } = new URL(url);
    expect(new Headers(init.headers).get("Authorization")).toBe("Bearer account-a");
    state.requests.push(pathname);
    if (pathname.endsWith("/" + documentId)) return Response.json({ id: documentId, mimeType: "application/pdf",
      md5Checksum: properties.sourceMd5, size: "2500" });
    if (pathname.endsWith("/" + document.id)) return Response.json({ schema: 1, sourceId: documentId });
    if (pathname.endsWith("/generateIds")) {
      expect(searchParams.get("space")).toBe("appDataFolder");
      return Response.json({ ids: Array.from({ length: Number(searchParams.get("count")) }, () =>
        state.fail === "duplicate-ids" ? "duplicate" : `allocated-${++serial}`) });
    }
    if (pathname.startsWith("/upload/")) {
      expect(init.method).toBe("POST");
      expect(searchParams.get("uploadType")).toBe("multipart");
      const [, header, data] = String(init.body).split("\r\n\r\n");
      const meta = JSON.parse(header.split("\r\n")[0]);
      expect(meta.parents).toEqual(["appDataFolder"]);
      expect(Object.keys(meta.appProperties).length).toBeLessThanOrEqual(30);
      if (meta.appProperties.kind === "publication-root") meta.id = `migration-${++serial}`;
      else state.ids.push(meta.id);
      if (meta.appProperties.kind === "generation" && state.headFault === "before") throw new Error("Head interrupted");
      if (state.fail === "before") throw new Error("Interrupted");
      if (files.has(meta.id)) return new Response(null, { status: 409 });
      meta.spaces = ["appDataFolder"];
      meta.createdTime = new Date(1_700_000_000_000 + serial).toISOString();
      const body = JSON.parse(data.split("\r\n")[0]);
      files.set(meta.id, { meta, body: state.fail === "corrupt" ? { ...body, pages: [3, 4] } : body });
      if (meta.appProperties.kind === "generation" && state.headFault === "after") throw new Error("Head response lost");
      if (state.fail === "after") throw new Error("Lost response");
      if (state.fail === "mismatched-id") return Response.json({ ...meta, id: "unrelated-record" });
      return Response.json(meta);
    }
    if (pathname.endsWith("/files")) {
      expect(searchParams.get("spaces")).toBe("appDataFolder");
      const name = searchParams.get("q")?.match(/name = '([^']+)'/)?.[1];
      if (name === document.name) return Response.json({ files: [document] });
      const matching = Array.from(files.values()).map(({ meta }) => meta).filter((meta) => meta.name === name);
      if (state.headFault === "hidden" && name?.startsWith("generation-") && !name.startsWith("generation-assignment-"))
        return Response.json({ files: [] });
      return Response.json({ files: state.hideName || (state.hiddenRoot && name?.startsWith("publication-root")) ? [] : matching });
    }
    const file = files.get(pathname.split("/").at(-1)!);
    if (!file || state.hideSlots) return new Response(null, { status: 404 });
    if (init.method === "DELETE") {
      files.delete(file.meta.id);
      return new Response(null, { status: 204 });
    }
    return Response.json(searchParams.get("alt") === "media" ? file.body : file.meta);
  }));
  return state;
}

const input = { id: "00000000-0000-4000-8000-000000000001", kind: "quiz" as const,
  documentId, sourceMd5: properties.sourceMd5 };
const begin = () => beginGeneration("subject", "account-a", input);

it.each([true, false])("binds simultaneous begins to one physical head and keeps its assignment through cleanup (legacy %s)", async (legacy) => {
  const state = drive(legacy);
  const [a, b] = await Promise.all([begin(), begin()]);
  expect(a).toEqual(b);
  const byKind = (kind: string) => [...state.files.values()].filter((entry) => entry.meta.appProperties?.kind === kind);
  expect(byKind("generation-assignment")).toHaveLength(1);
  expect(byKind("generation")).toHaveLength(1);
  const head = byKind("generation")[0].meta;
  expect(byKind("generation-assignment")[0].body).toMatchObject({ headId: head.id,
    publicationRoot: head.appProperties!.publicationRoot });
  const scope = { operationId: input.id, sourceMd5: input.sourceMd5, documentId };
  await expect(deleteTemporaryAppData("account-a", byKind("generation-assignment")[0].meta, scope))
    .rejects.toMatchObject({ status: 400 });
  await deleteTemporaryAppData("account-a", head, scope);
  expect(byKind("generation")).toHaveLength(0);
  expect(byKind("generation-assignment")).toHaveLength(1);
  await expect(publish()).resolves.toEqual(item);
});

it.each(["before", "after", "hidden"] as const)("recovers the same reserved head after a %s fault", async (fault) => {
  const state = drive(true);
  state.headFault = fault;
  if (fault === "after") await expect(begin()).resolves.toMatchObject(input);
  else await expect(begin()).rejects.toMatchObject({ status: 503 });
  const assignment = [...state.files.values()].find(({ meta }) => meta.appProperties?.kind === "generation-assignment")!;
  const { headId, publicationRoot } = assignment.body as { headId: string; publicationRoot: string };
  expect(state.ids.at(-1)).toBe(headId);
  state.headFault = "";
  await expect(begin()).resolves.toMatchObject(input);
  expect(state.files.get(headId)?.meta.appProperties?.publicationRoot).toBe(publicationRoot);
  expect([...state.files.values()].filter(({ meta }) => meta.appProperties?.kind === "generation")).toHaveLength(1);
});

it("stops on ambiguous visible generations at begin, binding and final publication", async () => {
  const state = drive();
  const operation = await begin();
  const head = [...state.files.values()].find(({ meta }) => meta.appProperties?.kind === "generation")!;
  const extra = structuredClone(head);
  extra.meta.id = "second-head";
  extra.meta.appProperties!.publicationRoot = "different-reservation";
  state.files.set(extra.meta.id, extra);
  for (const work of [begin, () => generationOperation("subject", "account-a", input),
    () => publishImmutableAppData("account-a", "artifact-new.json", item, { kind: "artifact", documentId,
      operationId: input.id, sourceMd5: input.sourceMd5, generationStart: operation.startedAt })]) {
    await expect(work()).rejects.toMatchObject({ code: "AMBIGUOUS_RECORD" });
  }
  expect([...state.files.values()].some(({ meta }) => meta.appProperties?.kind === "artifact")).toBe(false);
});

it("reuses the same physical ID across interruption, lost response and stale name index", async () => {
  const state = drive();
  state.fail = "before";
  await expect(publish()).rejects.toThrow("Interrupted");
  expect(state.files.size).toBe(0);
  state.fail = "after";
  await expect(publish()).resolves.toEqual(item);
  expect(state.ids).toEqual([root, root]);
  state.fail = "";
  state.hideName = true;
  await expect(publish()).resolves.toEqual(item);
  await expect(publish({ ...item, pages: [2, 3] })).rejects.toMatchObject({ status: 409 });
  expect(state.files.size).toBe(1);
  state.hideSlots = true;
  await expect(publish()).rejects.toMatchObject({ status: 503 });
  expect(state.ids).toEqual([root, root, root]);
});

it("reconciles competing legacy roots before publication and keeps immutable descendants reachable", async () => {
  const state = drive(true);
  const same = await Promise.all([publish(), publish()]);
  expect(same).toEqual([item, item]);
  const records = () => [...state.files.values()].filter(({ meta }) => meta.appProperties?.kind === "knowledge");
  expect(records()).toHaveLength(1);
  expect(new Set(state.ids).size).toBe(1);
  const next = { ...item, pages: [6, 7] };
  await expect(publish(next, "knowledge-second.json")).resolves.toEqual(next);
  expect(records()).toHaveLength(2);
  expect(records()[0].body).toEqual(item);
  expect(Object.values(records()[0].meta.appProperties!)).toContain(records()[1].meta.id);
  await expect(publish()).resolves.toEqual(item);
});

it("does not publish before the legacy assignment becomes visible", async () => {
  const state = drive(true);
  state.hiddenRoot = true;
  await expect(publish()).rejects.toMatchObject({ status: 503 });
  expect(state.ids).toHaveLength(0);
  state.hiddenRoot = false;
  await expect(publish()).resolves.toEqual(item);
  expect(state.files.size).toBe(2);
});

it("uses the preassigned generation ID on an old document and rejects mismatched operation metadata", async () => {
  const state = drive(true);
  const operationId = "00000000-0000-4000-8000-000000000001";
  const startedAt = "2026-11-01T00:00:00.000Z";
  const publicationRoot = "fixed-generation-assignment";
  const head = { id: "legacy-generation", name: `generation-${operationId}.json`, createdTime: startedAt,
    appProperties: { app: "margin-v1", kind: "generation", operationId, documentId, publicationRoot,
      sourceMd5: properties.sourceMd5 } };
  state.files.set(head.id, { meta: head, body: {} });
  const save = (sourceMd5: string) => publishImmutableAppData("account-a", "artifact-one.json", item,
    { kind: "artifact", operationId, generationStart: startedAt, documentId, sourceMd5 });
  await expect(save("b".repeat(32))).rejects.toMatchObject({ status: 409 });
  expect(state.ids).toHaveLength(0);
  const results = await Promise.all([save(properties.sourceMd5), save(properties.sourceMd5)]);
  expect(results).toEqual([item, item]);
  expect(state.ids).toEqual([publicationRoot, publicationRoot]);
  expect(state.files.size).toBe(2);
});

it.each(["corrupt", "mismatched-id", "duplicate-ids"] as const)("rejects %s Drive responses", async (fail) => {
  const state = drive();
  state.fail = fail;
  await expect(publish()).rejects.toMatchObject({ status: expect.any(Number) });
  expect(state.files.size).toBe(fail === "duplicate-ids" ? 0 : 1);
});

it("rejects an unrelated private record before following any of its child IDs", async () => {
  const state = drive();
  await publish();
  state.files.get(root)!.meta.appProperties!.documentId = "other-pdf";
  await expect(publish()).rejects.toMatchObject({ status: 409 });
  await expect(publish(item, "other.json")).rejects.toMatchObject({ status: 409 });
  expect(state.ids).toEqual([root]);
});

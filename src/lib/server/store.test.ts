import { afterEach, describe, expect, it, vi } from "vitest";
import { beginGeneration, importPdf, setProgress } from "./store";

afterEach(() => vi.unstubAllGlobals());

describe("Drive-only PDF library records", () => {
  it("registers a selected PDF in the app data folder without copying its bytes", async () => {
    const calls: Array<{ url: string; options?: RequestInit }> = [];
    const fetchMock = vi.fn(async (url: string | URL, options?: RequestInit) => {
      const target = String(url); calls.push({ url: target, options });
      if (target.includes("/drive/v3/files/generateIds")) return Response.json({ ids: ["drive-assigned-root"] });
      if (target.includes("/drive/v3/files/file12345678")) return Response.json({ id: "file12345678", name: "Course.pdf",
        mimeType: "application/pdf", size: "50000", md5Checksum: "a".repeat(32), capabilities: { canDownload: true } });
      if (target.includes("/upload/drive/v3/files?")) return Response.json({ id: "record12345678", name: "document-file12345678.json",
        description: "Course.pdf", appProperties: { kind: "document", documentId: "file12345678" } });
      if (target.includes("/drive/v3/files?")) return Response.json({ files: [] });
      throw new Error(`Unexpected URL: ${target}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    const imported = await importPdf("access-token", "file12345678");
    expect(imported.record.sourceId).toBe("file12345678");
    expect(imported.item.name).toBe("Course.pdf");
    const listUrl = new URL(calls.find((call) => call.url.includes("/drive/v3/files?"))!.url);
    expect(listUrl.searchParams.get("spaces")).toBe("appDataFolder");
    const allocation = new URL(calls.find(({ url }) => url.includes("/generateIds"))!.url);
    expect(allocation.searchParams.get("space")).toBe("appDataFolder");
    expect(allocation.searchParams.get("count")).toBe("1");
    const upload = calls.find((call) => call.url.includes("/upload/drive/v3/files?"))!;
    expect(String(upload.options?.body)).toContain('"parents":["appDataFolder"]');
    expect(String(upload.options?.body)).toContain('"publicationRoot":"drive-assigned-root"');
    expect(String(upload.options?.body)).not.toContain("%PDF-");
  });

  it("rejects a non-PDF file", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ id: "file12345678", name: "Notes.txt",
      mimeType: "text/plain", size: "1000", md5Checksum: "a".repeat(32) })));
    await expect(importPdf("access-token", "file12345678")).rejects.toMatchObject({ status: 415 });
  });
  it("rejects a trashed source even if the PDF still has a matching checksum", async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json({ id: "file12345678", trashed: true,
      mimeType: "application/pdf", size: "50000", md5Checksum: "a".repeat(32) }));
    vi.stubGlobal("fetch", fetch);
    await expect(importPdf("token", "file12345678")).rejects.toMatchObject({ status: 404 });
    expect(new URL(fetch.mock.calls[0][0]).searchParams.get("fields")?.split(",")).toContain("trashed");
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

it("reopens the same Drive generation after a lost response and starts fresh generations separately", async () => {
  const input = { id: "00000000-0000-4000-8000-000000000001", documentId: "file12345678",
    sourceMd5: "a".repeat(32), kind: "quiz" as const };
  let checksum = input.sourceMd5;
  const createdTime = "2026-12-04T00:00:00.000Z";
  const documentMeta = { id: "document-record", name: `document-${input.documentId}.json`,
    appProperties: { kind: "document", documentId: input.documentId, publicationRoot: "document-root" } };
  const records = new Map<string, { meta: typeof documentMeta; body: unknown }>();
  let serial = 0;
  const fetchMock = vi.fn(async (url: string | URL, options?: RequestInit) => {
    const target = new URL(url);
    const token = new Headers(options?.headers).get("Authorization");
    if (target.pathname.endsWith("/generateIds")) return Response.json({ ids:
      Array.from({ length: Number(target.searchParams.get("count")) }, () => `reserved-generation-${++serial}`) });
    if (target.pathname.startsWith("/upload/")) {
      const [, metadata, record] = String(options?.body).split("\r\n\r\n");
      const meta = { ...JSON.parse(metadata.split("\r\n")[0]), createdTime, spaces: ["appDataFolder"] };
      records.set(`${token}:${meta.name}`, { meta, body: JSON.parse(record.split("\r\n")[0]) });
      return Response.json(meta);
    }
    if (target.pathname.endsWith(`/${input.documentId}`)) return Response.json({ id: input.documentId,
      mimeType: "application/pdf", size: "2000", md5Checksum: checksum });
    if (target.pathname.endsWith(`/${documentMeta.id}`)) return Response.json({ schema: 1, sourceId: input.documentId });
    if (target.pathname.endsWith("/files")) {
      const name = target.searchParams.get("q")?.match(/name = '([^']+)'/u)?.[1];
      const meta = name === documentMeta.name ? documentMeta : records.get(`${token}:${name}`)?.meta;
      return Response.json({ files: meta ? [meta] : [] });
    }
    const saved = [...records].find(([key, value]) => key.startsWith(`${token}:`) && target.pathname.endsWith(`/${value.meta.id}`));
    if (!saved) return new Response(null, { status: 404 });
    return Response.json(target.searchParams.has("alt") ? saved[1].body : saved[1].meta);
  });
  vi.stubGlobal("fetch", fetchMock);
  await expect(beginGeneration("alice", "alice-token", input, true)).rejects.toMatchObject({ code: "GENERATION_EXPIRED" });
  expect(records.size).toBe(0);
  const binding = { sourceFormat: "layout-v2" as const, knowledge: { id: "snapshot", peers: ["peer"] } };
  const original = await beginGeneration("alice", "alice-token", input, false, "source-spans-v1",
    undefined, undefined, binding);
  expect(original).toMatchObject({ id: input.id, understandingFormat: "source-spans-v1", startedAt: createdTime, ...binding });
  expect(await beginGeneration("alice", "alice-token", input, true)).toEqual(original);
  expect(await beginGeneration("alice", "alice-token", input, false, "source-spans-v1")).toEqual(original);
  expect([...records.values()][1].meta.appProperties).toMatchObject({ publicationRoot: "reserved-generation-2" });
  expect(records.size).toBe(2);
  await expect(beginGeneration("bob", "bob-token", input, true)).rejects.toMatchObject({ code: "GENERATION_EXPIRED" });
  const fresh = { ...input, id: "00000000-0000-4000-8000-000000000002" };
  expect(await beginGeneration("alice", "alice-token", fresh)).not.toHaveProperty("understandingFormat");
  expect(records.size).toBe(4);
  checksum = "b".repeat(32);
  await expect(beginGeneration("alice", "alice-token", input, true)).rejects.toMatchObject({ status: 409 });
  expect(records.size).toBe(4);
});

it("sends a strong precondition, reopens the committed position and rejects stale writers",async()=>{
  const sourceId = "drive-pdf-0001", sourceMd5="a".repeat(32), revision="3";
  let record = {schema:1,sourceId,progress:{version:2,page:1,offset:0}};
  let writes = 0;
  vi.stubGlobal("fetch",async (url: string|URL, init: RequestInit) => {
    const path = String(url);
    if (init.method === "PATCH") {
      expect(new Headers(init.headers).get("If-Match")).toBe('"p2"');
      writes++; record=JSON.parse(String(init.body));
      return Response.json({});
    }
    if (path.includes("?alt=media")) return Response.json(record,{headers:{etag:'"p2"'}});
    if (path.includes("/files?")) return Response.json({files:[{id:"drive-record-0001",
      name:"document-"+sourceId+".json",appProperties:{kind:"document",documentId:sourceId}}]});
    if (path.includes(sourceId)) return Response.json({id:sourceId,version:revision,mimeType:"application/pdf",size:"5",md5Checksum:sourceMd5});
    throw Error("Unexpected request");
  });
  const expected = {op:crypto.randomUUID(),revision,sourceMd5,version:2};
  const first = await setProgress("dummy",sourceId,20,.2,expected);
  expect(first.version).toBe(3);
  expect(await setProgress("dummy",sourceId,20,.2,expected)).toEqual(first);
  await expect(setProgress("dummy",sourceId,21,0,{...expected,op:crypto.randomUUID()})).rejects.toMatchObject({status:409});
  await expect(setProgress("dummy",sourceId,30,0,{...expected,revision:"2"})).rejects.toMatchObject({status:412});
  await expect(setProgress("dummy",sourceId,50,0)).rejects.toMatchObject({status:409});
  expect(writes).toBe(1);
});

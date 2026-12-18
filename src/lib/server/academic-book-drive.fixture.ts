// Test-only Drive HTTP substitute. Preserve the app's metadata queries, generated
// IDs, conflicts and immutable readback rather than stubbing the stores.
import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

type Meta = {
  id: string;
  name: string;
  createdTime: string;
  modifiedTime: string;
  appProperties: Record<string, string>;
  trashed?: boolean;
};

export function persist(path: string, data: unknown) {
  const staging = path + ".tmp";
  writeFileSync(staging, JSON.stringify(data), { flush: true });
  renameSync(staging, path);
}

export const testToken = "dummy-book-token";
export const documentId = "book-source-1";

export function virtualDrive(dir: string, md5Checksum: string, size: number, dropReceipt = false) {
  const files = new Map<string, Meta>();
  const folder = join(dir, "appDataFolder");
  mkdirSync(folder, { recursive: true });
  const file = (id: string) => {
    if (!/^[\w-]{8,160}$/.test(id)) throw Error("Unsafe Drive ID");
    return join(folder, id + ".json");
  };
  const read = (id: string) => JSON.parse(readFileSync(file(id), "utf8"));
  for (const name of readdirSync(folder).filter(n => n.endsWith(".json"))) {
    const { meta } = read(name.slice(0, -5));
    files.set(meta.id, meta);
  }
  function save(meta: Meta, data: unknown) {
    persist(file(meta.id), { meta, data });
    files.set(meta.id, meta);
    if (dropReceipt && meta.appProperties.kind === "artifact") {
      dropReceipt = false;
      throw Error("Simulated loss after publication");
    }
    return Response.json(meta);
  }
  return (url: URL, init: RequestInit) => {
    if (new Headers(init.headers).get("authorization") !== "Bearer " + testToken) throw Error("Foreign credential");
    const match = url.pathname.match(/^\/(?:upload\/)?drive\/v3\/files(?:\/([\w-]+))?$/);
    if (!match) throw Error("Unexpected Drive operation");
    const id = match[1];
    const query = url.searchParams;
    if (id === documentId && !query.has("alt")) return Response.json({
      id, name: "CONTROL.pdf", size: String(size), mimeType: "application/pdf", md5Checksum,
      version: "1", modifiedTime: "2026-12-01T00:00:00Z", capabilities: { canDownload: true },
    });
    if (id === "generateIds") return Response.json({ ids: Array.from({ length: Number(query.get("count")) }, () => randomUUID()) });
    const now = new Date().toISOString();
    if (init.method === "POST" && query.get("uploadType") === "multipart") {
      const [, header, body] = String(init.body).split("\r\n\r\n");
      const input = JSON.parse(header.split("\r\n")[0]);
      const key = input.id ?? randomUUID();
      if (files.has(key)) return new Response(null, { status: 409 });
      return save({ ...input, id: key, createdTime: now, modifiedTime: now, spaces: ["appDataFolder"] },
        JSON.parse(body.split("\r\n")[0]));
    }
    if (!id && query.get("spaces") === "appDataFolder") {
      const q = query.get("q") || "";
      const properties = [...q.matchAll(/key='([^']+)' and value='([^']*)'/g)];
      const name = q.match(/name = '([^']*)'/)?.[1];
      const start = Number(query.get("pageToken"));
      const end = start + Number(query.get("pageSize"));
      const [field, direction] = (query.get("orderBy") || "createdTime asc").split(" ");
      const key = field === "modifiedTime" ? "modifiedTime" : "createdTime";
      const rows = Array.from(files.values()).filter(row => !row.trashed && (!name || row.name === name)
        && properties.every(([, prop, value]) => row.appProperties[prop] === value));
      rows.sort((a, b) => a[key].localeCompare(b[key]) * (direction === "desc" ? -1 : 1));
      return Response.json({ files: rows.slice(start, end), nextPageToken: end < rows.length ? String(end) : undefined });
    }
    const meta = files.get(id);
    if (!meta || meta.trashed) return new Response(null, { status: 404 });
    if (init.method === "DELETE") return save({ ...meta, trashed: true }, null);
    if (init.method === "PATCH") {
      const update = JSON.parse(String(init.body));
      return query.get("uploadType") === "media" ? save({ ...meta, modifiedTime: now }, update)
        : save({ ...meta, ...update, modifiedTime: now }, read(id).data);
    }
    return Response.json(query.get("alt") === "media" ? read(id).data : meta);
  };
}

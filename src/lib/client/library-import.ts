import { api, ApiError } from "./api";

const valid = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9_-]{8,160}$/.test(v);
const ttl = 24 * 3600_000;
export function importQueue(connection: string) {
  const key = "margin:imports:" + encodeURIComponent(connection);
  return {
    read(): string[] {
      try {
        const value = JSON.parse(sessionStorage.getItem(key) || "null");
        if (value && value.until > Date.now() && value.until <= Date.now() + ttl &&
          Array.isArray(value.ids) && value.ids.every(valid)) return [...new Set<string>(value.ids)];
        sessionStorage.removeItem(key);
      } catch { /* No durable queue available. */ }
      return [];
    },
    save(ids: string[]) {
      try {
        if (!ids.every(valid)) return false;
        if (!ids.length) sessionStorage.removeItem(key);
        else sessionStorage.setItem(key, JSON.stringify({ until: Date.now() + ttl, ids }));
        return true;
      } catch { return false; }
    },
  };
}

export async function reconcileImport(fileId: string) {
  if (!valid(fileId)) throw new Error("Mã tệp không hợp lệ.");
  const verify = async () => {
    const { record, file } = await api<{ record: { sourceId: string }; file: { id: string } }>("/api/library/" + fileId);
    if (record.sourceId !== fileId || file.id !== fileId) throw new Error("Chưa xác nhận đúng tệp.");
  };
  try { await verify(); return; }
  catch (e) { if (!(e instanceof ApiError && e.status === 404)) throw e; }
  try { await api("/api/library", { method: "POST", body: JSON.stringify({ fileId }) }); }
  catch (e) {
    if (e instanceof ApiError && e.status < 500) throw e;
    try { await verify(); return; } catch { throw e; }
  }
  await verify();
}

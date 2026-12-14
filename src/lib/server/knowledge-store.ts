import type { GenerationOperation } from "../shared/types";
import { knowledgeFormat } from "../shared/academic-relations";
import { developChapters, type Knowledge, type Selection } from "./chapter-knowledge";
import { signMap, verifyMap } from "./crypto";
import { AppError } from "./errors";
import { findAppData, listAppData, readAppData } from "./google";
import { publishImmutableAppData } from "./immutable-appdata";
import { checkedPdf, getDocumentRecord } from "./store";

type Principal = { sub: string; accessToken: string };
type Source = Pick<GenerationOperation, "documentId" | "sourceMd5">;
type Pin = NonNullable<GenerationOperation["knowledge"]>;
type Snapshot = { body: Knowledge; signature: string };
// Process-local acceleration for immutable content only. Never cache the access decision or a token.
const warm = new Map<string, { value: Knowledge; until: number }>();
const nameOf = (id: string) => "knowledge-" + id + ".json";
const stale = () => new AppError(409, "Tư liệu đối chiếu đã thay đổi hoặc mất quyền đọc. Hãy mở lại PDF và lập lượt mới.", "STALE_KNOWLEDGE");
const isId = (id: unknown): id is string => typeof id === "string" && /^[a-f0-9]{64}$/u.test(id);

async function requireCurrent({ accessToken }: Principal, { documentId, sourceMd5 }: Source) {
  const [, file] = await Promise.all([getDocumentRecord(accessToken, documentId), checkedPdf(accessToken, documentId)]);
  if (file.trashed || file.md5Checksum !== sourceMd5) throw stale();
  return file;
}

export async function indexKnowledge(owner: Principal, source: Source, selection: Selection) {
  const file = await requireCurrent(owner, source);
  const current = developChapters(owner.sub, source.documentId, source.sourceMd5, selection);
  const value = { body: current, signature: signMap(current) };
  await publishImmutableAppData(owner.accessToken, nameOf(current.id), value, {
    kind: "knowledge", documentId: current.documentId, sourceMd5: current.sourceMd5, knowledgeId: current.id });
  return { current, title: file.name };
}

async function readKnowledge(owner: Principal, id: string) {
  if (!isId(id)) throw stale();
  const meta = await findAppData(owner.accessToken, nameOf(id), { unique: true });
  const props = meta?.appProperties;
  if (!meta || props?.kind !== "knowledge" || props.knowledgeId !== id || !props.documentId || !props.sourceMd5) throw stale();
  const file = await requireCurrent(owner, { documentId: props.documentId, sourceMd5: props.sourceMd5 });
  const key = JSON.stringify([owner.sub, id, props.documentId, props.sourceMd5, meta.id, meta.modifiedTime, knowledgeFormat]);
  const now = Date.now();
  for (const [cacheKey, row] of warm) if (row.until <= now) warm.delete(cacheKey);
  const hit = meta.modifiedTime ? warm.get(key) : undefined;
  if (hit) return { ...hit.value, title: file.name };
  const saved = await readAppData<Snapshot>(owner.accessToken, meta.id);
  const body = saved?.body;
  if (body?.subject !== owner.sub || body.id !== id || body.format !== knowledgeFormat || body.sourceMd5 !== props.sourceMd5 ||
      body.documentId !== props.documentId || typeof saved.signature !== "string" || !verifyMap(body, saved.signature)) throw stale();
  if (meta.modifiedTime) {
    if (warm.size >= 6) warm.delete(warm.keys().next().value!);
    warm.set(key, { value: body, until: now + 90_000 });
  }
  return { ...body, title: file.name };
}

// Bounded discovery only on an explicit export or new generation; never silently swap a source on resume.
export async function relatedKnowledge(owner: Principal, current: Knowledge) {
  const peers: Knowledge[] = [];
  const topics = new Set(current.units.map(u => u.topic));
  const seen = new Set([current.documentId]);
  let scanned = 0, pageToken: string | undefined;
  do {
    const page = await listAppData(owner.accessToken, { kind: "knowledge", orderBy: "createdTime desc", pageSize: 32, pageToken });
    for (const meta of page.files ?? []) {
      const key = meta.appProperties?.knowledgeId;
      if (!isId(key) || seen.has(meta.appProperties?.documentId || "")) continue;
      if (++scanned > 12) return peers;
      try {
        const candidate = await readKnowledge(owner, key);
        if (seen.has(candidate.documentId)) continue;
        seen.add(candidate.documentId);
        if (candidate.units.some(u => topics.has(u.topic))) peers.push(candidate);
      } catch (error) {
        if (!(error instanceof AppError) || ![403, 404, 409, 415].includes(error.status)) throw error;
      }
      if (peers.length >= 2) return peers;
    }
    pageToken = page.nextPageToken;
  } while (pageToken && ++scanned < 12);
  return peers;
}

export async function pinKnowledge(owner: Principal, source: Source, id: string): Promise<Pin> {
  const current = await readKnowledge(owner, id);
  if (current.documentId !== source.documentId || current.sourceMd5 !== source.sourceMd5) throw stale();
  const peers = await relatedKnowledge(owner, current);
  return { id, peers: peers.map(p => p.id) };
}

export async function loadKnowledge(owner: Principal, source: Source, pin: Pin) {
  if (!Array.isArray(pin.peers) || pin.peers.length > 2) throw stale();
  const [current, ...peers] = await Promise.all([pin.id, ...pin.peers].map(id => readKnowledge(owner, id)));
  if (current.documentId !== source.documentId || current.sourceMd5 !== source.sourceMd5) throw stale();
  return { current, peers };
}

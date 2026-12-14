import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { MAX_LEARNING_RECORD_BYTES } from "@/lib/shared/limits";
import { AppError } from "./errors";
import { appDataMetadata, createAppData, findAppData, generateAppDataIds, listAppData, readAppData,
  type AppDataMeta } from "./google";

type Binding = Record<string, string> & { kind: string; documentId: string };
const durableKinds = new Set(["artifact", "knowledge", "generation-assignment"]);
const validId = (value?: string): value is string => !!value && /^[A-Za-z0-9_-]{8,100}$/.test(value);
const conflict = () => new AppError(409, "Mã lưu trữ đã gắn với một nội dung khác. Bản cũ vẫn được giữ nguyên.");
const retry = () => new AppError(503, "Chưa xác nhận được mã lưu trữ trên Drive. Hãy thử lại cùng lượt tạo.");

// Old document records have no preassigned ID. Keep their body and reading progress
// untouched. Reconcile any concurrent migration candidates by server creation order.
async function legacyRoot(token: string, document: AppDataMeta, documentId: string) {
  const name = `publication-root-${document.id}.json`;
  const candidates = async () => {
    const { files = [], nextPageToken } = await listAppData(token, { name, pageSize: 32, orderBy: "createdTime asc" });
    if (nextPageToken || files.some((meta) => meta.name !== name || !meta.createdTime ||
        meta.appProperties?.kind !== "publication-root" || meta.appProperties.documentId !== documentId ||
        !validId(meta.appProperties.publicationRoot))) throw retry();
    return files.sort((a, b) => a.createdTime!.localeCompare(b.createdTime!) || (a.id < b.id ? -1 : 1));
  };
  let records = await candidates();
  if (!records.length) {
    const [publicationRoot] = await generateAppDataIds(token, 1);
    const created = await createAppData(token, name, { schema: 1, documentId, publicationRoot },
      { kind: "publication-root", documentId, publicationRoot });
    records = await candidates();
    if (!records.some(({ id }) => id === created.id)) throw retry();
  }
  const selected = records[0];
  const publicationRoot = selected.appProperties!.publicationRoot;
  if (!isDeepStrictEqual(await readAppData(token, selected.id), { schema: 1, documentId, publicationRoot })) throw conflict();
  return publicationRoot;
}

async function publicationAssignment(token: string, properties: Binding) {
  const { documentId, operationId } = properties;
  if (properties.kind === "artifact" && operationId) {
    const generationName = `generation-${operationId}.json`;
    const head = await findAppData(token, generationName, { unique: true });
    if (!head) throw retry();
    const assigned = head.appProperties?.publicationRoot;
    if (assigned !== undefined) {
      const props = head.appProperties!;
      if (head.name !== generationName || props.kind !== "generation" || props.documentId !== documentId ||
          props.operationId !== operationId || props.sourceMd5 !== properties.sourceMd5 ||
          head.createdTime !== properties.generationStart || !validId(assigned)) throw conflict();
      return assigned;
    }
  }
  const name = `document-${documentId}.json`;
  const document = await findAppData(token, name, { unique: true });
  if (document?.name !== name || document.appProperties?.kind !== "document" ||
      document.appProperties.documentId !== documentId) throw conflict();
  const root = document.appProperties.publicationRoot;
  if (root === undefined) return legacyRoot(token, document, documentId);
  if (!validId(root)) throw conflict();
  return root;
}

// A document reserves one Drive ID before publication. Each immutable file reserves
// eight child IDs atomically in its create. The hash of the requested name selects
// the next child on a collision. No mutable manifest, local lock or name-based
// fallback can fork the assignment. Only durable records may host these pointers.
export async function publishImmutableAppData<T>(accessToken: string, name: string, value: T,
  properties: Binding, description = "", sameReplay: (stored: T, proposed: T) => boolean = isDeepStrictEqual): Promise<T> {
  const { documentId, kind } = properties;
  if (!durableKinds.has(kind) || !/^[A-Za-z0-9_-]{8,160}$/.test(documentId)) throw conflict();
  const json = JSON.stringify(value);
  if (Buffer.byteLength(json) > MAX_LEARNING_RECORD_BYTES) throw new AppError(413, "Learning record is too large.");
  const proposed = JSON.parse(json) as T;
  const confirm = async (meta: AppDataMeta, created: boolean) => {
    if (meta.name !== name || meta.appProperties?.kind !== kind || meta.appProperties.documentId !== documentId ||
        Object.entries(properties).some(([key, expected]) => meta.appProperties?.[key] !== expected)) throw conflict();
    const stored = await readAppData<T>(accessToken, meta.id);
    if (created) {
      if (!isDeepStrictEqual(stored, proposed))
        throw new AppError(502, "Chưa xác nhận được toàn bộ nội dung đã lưu. Hãy thử lại cùng lượt tạo.");
    } else if (!sameReplay(stored, proposed)) throw conflict();
    return stored;
  };
  // Historical artifacts predate physical assignment and keep their original IDs.
  const existing = await findAppData(accessToken, name, { unique: kind === "generation-assignment" });
  if (existing) return confirm(existing, false);
  const publicationRoot = await publicationAssignment(accessToken, properties);
  const digest = createHash("sha256").update(name).digest();
  let id = publicationRoot;
  const seen = new Set<string>();
  for (let depth = 0; depth < 12; depth++) {
    if (!validId(id) || seen.has(id)) throw conflict();
    seen.add(id);
    let meta = await appDataMetadata(accessToken, id);
    if (!meta) {
      const children = await generateAppDataIds(accessToken, 8);
      const links = Object.fromEntries(children.map((child, index) => [`slot${index}`, child]));
      let created: AppDataMeta | undefined;
      try {
        created = await createAppData(accessToken, name, proposed, { ...properties, publicationRoot, ...links }, description, id);
      } catch (error) {
        if (error instanceof AppError && error.code !== "DRIVE_ID_CONFLICT" && error.status < 500) throw error;
        // A lost response may hide an accepted write. Never allocate a second ID.
        meta = await appDataMetadata(accessToken, id);
        if (!meta) throw error instanceof AppError && error.code === "DRIVE_ID_CONFLICT" ? retry() : error;
      }
      if (created) {
        if (created.id !== id || created.appProperties?.publicationRoot !== publicationRoot ||
            children.some((child, index) => created!.appProperties?.[`slot${index}`] !== child)) throw retry();
        return confirm(created, true);
      }
    }
    const props = meta?.appProperties;
    if (!meta || props?.publicationRoot !== publicationRoot || props.documentId !== documentId ||
        !durableKinds.has(props.kind)) throw conflict();
    if (meta.name === name) return confirm(meta, false);
    id = props[`slot${digest[depth] & 7}`];
  }
  throw retry();
}

// The immutable assignment is never a temporary generation head. Cleanup can
// remove the latter without deleting a branch of the document's reservation tree.
export async function reserveGeneration(token: string, operation: {
  id: string; documentId: string; startedAt: string; sourceMd5: string;
}) {
  const fingerprint = createHash("sha256").update(JSON.stringify({ ...operation, startedAt: undefined })).digest("hex");
  const [headId, publicationRoot] = await generateAppDataIds(token, 2);
  const value = { schema: 1, fingerprint, headId, publicationRoot };
  return publishImmutableAppData(token, `generation-assignment-${operation.id}.json`, value, {
    kind: "generation-assignment", documentId: operation.documentId, sourceMd5: operation.sourceMd5, fingerprint,
  }, "", (stored) => stored?.schema === 1 && stored.fingerprint === fingerprint && validId(stored.headId) &&
    validId(stored.publicationRoot) && stored.headId !== stored.publicationRoot);
}

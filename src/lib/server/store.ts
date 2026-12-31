import { knowledgeFormat } from "@/lib/shared/academic-relations";
import type { Knowledge } from "./chapter-knowledge";
import { validIntent } from "@/lib/shared/quiz-attempt";
import { signMap, verifyMap } from "./crypto";
import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { AppDataMeta } from "./google";
import { appDataMetadata, createAppData, deleteAppData, driveFile, findAppData, generateAppDataIds, listAppData, readAppData, updateAppData } from "./google";
import { documentRegistration, type DocumentRegistration } from "./library-registration";
import { runtimeAvailable } from "./section-quiz-runtime-store";
import { publishImmutableAppData, reserveGeneration } from "./immutable-appdata";
import { AppError } from "./errors";
import type { ArtifactRecord, AttemptRecord, DocumentRecord, DriveFile, GenerationOperation, LibraryItem, RecoverableGeneration, SignedMap } from "@/lib/shared/types";
import { QUIZ_PLAN_REVISION } from "@/lib/shared/limits";
import { hasRecoverableInferenceCheckpoint } from "./checkpoint-store";

const PDF_MIME = "application/pdf";
const MAX_PDF_SIZE = 250 * 1024 * 1024;

export function validSourceId(id: string): boolean { return /^[A-Za-z0-9_-]{8,160}$/.test(id); }
export function documentName(sourceId: string): string { return `document-${sourceId}.json`; }

function documentItem(meta: AppDataMeta): LibraryItem {
  return { sourceId: meta.appProperties?.documentId || "", name: meta.description || "Untitled PDF",
    recordId: meta.id, importedAt: meta.appProperties?.importedAt || meta.modifiedTime };
}

export async function listLibrary(accessToken: string, pageToken?: string) {
  const result = await listAppData(accessToken, { kind: "document", pageSize: 100, pageToken, orderBy: "modifiedTime desc" });
  return { documents: (result.files || []).map(documentItem).filter((item) => validSourceId(item.sourceId)),
    nextPageToken: result.nextPageToken || null };
}

export async function getDocumentRecord(accessToken: string, sourceId: string, owner?: string): Promise<{ record: DocumentRecord; meta: AppDataMeta }> {
  if (!validSourceId(sourceId)) throw new AppError(400, "Invalid document ID.");
  const name = documentName(sourceId);
  let meta = await findAppData(accessToken, name, { unique: true });
  const registration = owner && runtimeAvailable() ? documentRegistration(owner, sourceId) : null;
  if (registration) {
    // Listing can lag a committed create. Reopen only the exact reserved file.
    meta ??= await appDataMetadata(accessToken, registration.id);
    if (meta) requireRegistration(meta, name, sourceId, registration);
  }
  return readDocumentRecord(accessToken, sourceId, meta);
}

async function readDocumentRecord(accessToken: string, sourceId: string, meta: AppDataMeta | null) {
  if (!meta || meta.appProperties?.kind !== "document" || meta.appProperties.documentId !== sourceId) {
    throw new AppError(404, "PDF is not in your library.");
  }
  const record = await readAppData<DocumentRecord>(accessToken, meta.id);
  if (record?.schema !== 1 || record.sourceId !== sourceId) throw new AppError(502, "Library record is damaged.");
  return { record, meta };
}

export async function checkedPdf(accessToken: string, sourceId: string): Promise<DriveFile> {
  const file = await driveFile(accessToken, sourceId);
  if (file.trashed || file.id !== sourceId) throw new AppError(404, "Không còn tìm thấy tài liệu trong Google Drive.");
  const size = Number(file.size);
  if (file.mimeType !== PDF_MIME || file.capabilities?.canDownload === false) {
    throw new AppError(415, "Only downloadable PDF files can be opened.");
  }
  if (!Number.isSafeInteger(size) || size < 1 || size > MAX_PDF_SIZE) {
    throw new AppError(413, "PDF must be between 1 byte and 250 MB.");
  }
  if (!file.md5Checksum || !/^[a-f0-9]{32}$/i.test(file.md5Checksum)) {
    throw new AppError(415, "Google Drive did not provide a stable checksum for this PDF.");
  }
  return file;
}

const importing = new Map<string, Promise<unknown>>();
export async function importPdf(accessToken: string, sourceId: string, owner?: string) {
  const key = createHash("sha256").update(JSON.stringify([owner || accessToken, sourceId])).digest("hex");
  while (importing.has(key)) await importing.get(key)!.catch(() => {});
  const request = registerPdf(accessToken, sourceId, owner);
  importing.set(key, request);
  try { return await request; } finally { importing.delete(key); }
}

function requireRegistration(meta: AppDataMeta, name: string, sourceId: string, registration: DocumentRegistration) {
  if (meta.id !== registration.id || meta.name !== name || meta.appProperties?.kind !== "document" ||
      meta.appProperties.documentId !== sourceId || meta.appProperties.publicationRoot !== registration.publicationRoot) {
    throw new AppError(409, "Bản đăng ký PDF đã khác. Các bản ghi hiện có được giữ nguyên.", "DOCUMENT_REGISTRATION_CHANGED");
  }
}

async function registerPdf(accessToken: string, sourceId: string, owner?: string) {
  if (!validSourceId(sourceId)) throw new AppError(400, "Invalid Drive file ID.");
  const file = await checkedPdf(accessToken, sourceId);
  const name = documentName(sourceId);
  const existing = await findAppData(accessToken, name, { unique: true });
  const localOwner = owner && runtimeAvailable() ? owner : undefined;
  const pending = localOwner ? documentRegistration(localOwner, sourceId) : null;
  if (existing) {
    if (pending) requireRegistration(existing, name, sourceId, pending);
    const { record } = await readDocumentRecord(accessToken, sourceId, existing);
    return { item: documentItem(existing), record, file, alreadyImported: true };
  }
  const now = new Date().toISOString();
  const record: DocumentRecord = { schema: 1, sourceId, name: file.name.slice(0, 200), importedAt: now,
    importedMd5: file.md5Checksum!, progress: { page: 1, offset: 0, updatedAt: now, revision: file.version, sourceMd5: file.md5Checksum, version: 0 } };
  if (!localOwner) {
    const [publicationRoot] = await generateAppDataIds(accessToken, 1);
    const meta = await createAppData(accessToken, name, record,
      { kind: "document", documentId: sourceId, importedAt: now, publicationRoot }, record.name);
    return { item: documentItem(meta), record, file, alreadyImported: false };
  }

  let registration = pending;
  if (!registration) {
    const [id, publicationRoot] = await generateAppDataIds(accessToken, 2);
    registration = documentRegistration(localOwner, sourceId, { id, publicationRoot });
  }
  if (!registration) throw new AppError(503, "Chưa giữ được mã đăng ký PDF. Hãy thử lại cùng một tệp.");

  let meta = await appDataMetadata(accessToken, registration.id);
  let created = false;
  if (!meta) {
    try {
      await createAppData(accessToken, name, record,
        { kind: "document", documentId: sourceId, importedAt: now, publicationRoot: registration.publicationRoot },
        record.name, registration.id);
      created = true;
    } catch (error) {
      if (error instanceof AppError && error.status < 500 && error.code !== "DRIVE_ID_CONFLICT") throw error;
    }
    meta = await appDataMetadata(accessToken, registration.id);
  }
  if (!meta) throw new AppError(503, "Chưa xác nhận bản ghi trên Drive. Hãy thử lại cùng một tệp.");
  requireRegistration(meta, name, sourceId, registration);
  const { record: saved } = await readDocumentRecord(accessToken, sourceId, meta);
  return { item: documentItem({ ...meta, description: saved.name }), record: saved, file, alreadyImported: !created };
}

export async function setProgress(accessToken: string, sourceId: string, page: number, offset: number,
  expected?: { revision?: unknown; sourceMd5?: unknown; version?: unknown; op?: unknown }, owner?: string) {
  if (!Number.isInteger(page) || page < 1 || page > 20_000 || !Number.isFinite(offset) || offset < 0 || offset > 1)
    throw new AppError(400, "Invalid reading position.");
  if (!expected || !validIntent(expected.op) || !Number.isSafeInteger(expected.version) || !expected.revision)
    throw new AppError(409, "Hãy tải lại Margin trước khi lưu vị trí.");
  const { meta } = await getDocumentRecord(accessToken, sourceId, owner);
  const headers: { etag?: string } = {};
  const record = await readAppData<DocumentRecord>(accessToken, meta.id, headers);
  const file = await checkedPdf(accessToken, sourceId);
  if (file.version !== expected.revision || file.md5Checksum !== expected.sourceMd5 ||
      record.schema !== 1 || record.sourceId !== sourceId) throw new AppError(412, "PDF đã đổi. Hãy tải lại.");
  const prior = record.progress;
  if (prior.op === expected.op && prior.page === page && prior.offset === offset && prior.revision === file.version && prior.sourceMd5===file.md5Checksum) return prior;
  if ((prior.version ?? 0) !== expected.version)
    throw new AppError(409, "Vị trí đã đổi trên thiết bị khác.", "POSITION_CHANGED");
  if (!headers.etag || headers.etag.startsWith("W/"))
    throw new AppError(409, "Drive chưa xác nhận phiên bản vị trí.", "POSITION_VALIDATOR");
  const progress = { page, offset, op: expected.op, version: (prior.version || 0) + 1,
    revision: file.version, sourceMd5: file.md5Checksum, updatedAt: new Date().toISOString() };
  await updateAppData(accessToken, meta.id, { ...record, progress }, headers.etag);
  const reopened=await getDocumentRecord(accessToken,sourceId,owner);
  const current=await checkedPdf(accessToken,sourceId);
  if(current.version!==file.version || current.md5Checksum!==file.md5Checksum)
    throw new AppError(412,"PDF đã đổi. Hãy tải lại.");
  if (reopened.meta.id!==meta.id || !isDeepStrictEqual(reopened.record.progress, progress))
    throw new AppError(409, "Vị trí đã đổi trên thiết bị khác.");
  return progress;
}

export async function getMap(accessToken: string, name: string): Promise<SignedMap | null> {
  const meta = await findAppData(accessToken, name);
  if (!meta) return null;
  if (meta.appProperties?.kind !== "map") throw new AppError(502, "Processing record has an invalid type.");
  return readAppData<SignedMap>(accessToken, meta.id);
}

export async function saveMap(accessToken: string, name: string, signed: SignedMap): Promise<void> {
  if (!signed.map.operationId) throw new AppError(400, "Processing operation is missing.");
  await createAppData(accessToken, name, signed,
    { kind: "map", documentId: signed.map.documentId, sourceMd5: signed.map.sourceMd5,
      operationId: signed.map.operationId });
}

function checkSectionBank(artifact: ArtifactRecord, meta: AppDataMeta) {
  if (!artifact?.sectionProof && !artifact?.sectionSignature && meta.appProperties?.profile !== "section-v1") return;
  const { sectionSignature, id, createdAt: _date, ...body } = artifact;
  if (!sectionSignature || !body.sectionProof || meta.appProperties?.profile !== "section-v1" ||
      meta.appProperties.artifactId !== id || body.generation?.operationId !== meta.appProperties.operationId ||
      !verifyMap(body,sectionSignature)) throw new AppError(409,"Nội dung bộ câu hỏi không khớp bằng chứng đã lưu.");
}

function artifactIdFor(key: string) {
  const hash = createHash("sha256").update(key).digest("hex");
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-${hash.slice(12, 16)}-${hash.slice(16, 20)}-${hash.slice(20, 32)}`;
}

export async function saveArtifact(accessToken: string, artifact: Omit<ArtifactRecord, "id" | "createdAt">,
  operationId?: string): Promise<ArtifactRecord> {
  const id = operationId ? artifactIdFor(operationId) : randomUUID();
  const name = `artifact-${id}.json`;
  if (operationId) {
    const existing = await findAppData(accessToken, name, { unique:true });
    if (existing) {
      if (existing.name !== name || existing.appProperties?.kind !== "artifact" ||
          existing.appProperties.documentId !== artifact.documentId || existing.appProperties.artifactId !== id)
        throw new AppError(409, "Mã lưu trữ không khớp học liệu.");
      const saved = await readAppData<ArtifactRecord>(accessToken, existing.id);
      checkSectionBank(saved,existing);
      const { id: savedId, createdAt: _createdAt, ...savedContent } = saved;
      // Earlier releases could publish a partial under the unqualified operation ID.
      if (operationId === artifact.generation?.operationId && savedId === id && saved.completion === "partial" &&
          artifact.completion === "complete" && saved.generation?.operationId === operationId &&
          saved.documentId === artifact.documentId && saved.sourceMd5 === artifact.sourceMd5 && saved.kind === artifact.kind) {
        return saveArtifact(accessToken, artifact, `${operationId}:complete`);
      }
      // A replay is safe only if the complete published resource is identical.
      // Equal question counts or matching metadata can still conceal stale work.
      if (savedId !== id || !isDeepStrictEqual(JSON.parse(JSON.stringify(savedContent)),
        JSON.parse(JSON.stringify(artifact)))) {
        throw new AppError(409, "This operation ID belongs to a different learning resource.");
      }
      return saved;
    }
  }
  const full: ArtifactRecord = { ...artifact, id, createdAt: new Date().toISOString() };
  if (full.completion !== "partial") await assertGenerationIsCurrent(accessToken, full);
  return publishImmutableAppData<ArtifactRecord>(accessToken, name, full,
    { kind: "artifact", documentId: full.documentId, artifactId: full.id, artifactKind: full.kind,
      ...(full.sectionProof ? { profile:"section-v1" } : {}),
      sourceMd5: full.sourceMd5, completion: full.completion || "complete",
      ...(full.resumable === undefined ? {} : { resumable: String(full.resumable) }),
      ...(full.generation ? { generationStart: full.generation.startedAt, operationId: full.generation.operationId } : {}) },
    `${full.kind === "summary" ? "Tóm tắt" : "Trắc nghiệm"} · ${full.createdAt}`,
    (stored, proposed) => !!stored?.createdAt && isDeepStrictEqual(stored, { ...proposed, createdAt: stored.createdAt }));
}

async function artifactFiles(accessToken: string, documentId: string) {
  if (!validSourceId(documentId)) throw new AppError(400, "Invalid document ID.");
  const files: AppDataMeta[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < 10; page++) {
    const result = await listAppData(accessToken, { kind: "artifact", documentId, pageSize: 100,
      orderBy: "createdTime desc", pageToken });
    files.push(...result.files || []);
    pageToken = result.nextPageToken;
    if (!pageToken) break;
  }
  if (pageToken) throw new AppError(503, "Thư viện học liệu quá lớn để đối soát an toàn. Chưa thay đổi bản hiện hành.");
  return files;
}

export function artifactOrder(meta: AppDataMeta): string {
  return `${meta.appProperties?.generationStart || meta.createdTime || meta.modifiedTime || ""}|${meta.appProperties?.operationId || meta.appProperties?.artifactId || meta.id}`;
}

export async function listArtifacts(accessToken: string, documentId: string) {
  return artifactItems(await artifactFiles(accessToken, documentId));
}

function artifactItems(files: AppDataMeta[]) {
  return files.filter((meta) => ["summary", "quiz"].includes(meta.appProperties?.artifactKind || "") &&
    /^[0-9a-f-]{36}$/i.test(meta.appProperties?.artifactId || "")).sort((a, b) =>
    (a.appProperties?.completion === "partial" ? 1 : 0) - (b.appProperties?.completion === "partial" ? 1 : 0) ||
    artifactOrder(b).localeCompare(artifactOrder(a)) || (b.createdTime || "").localeCompare(a.createdTime || ""))
    .map((meta) => {
      const props = meta.appProperties;
      const partial = props?.completion === "partial";
      const resumable = partial && props.resumable !== "false" && /^[0-9a-f-]{36}$/i.test(props.operationId || "") &&
        !files.some((candidate) => candidate.appProperties?.artifactKind === props.artifactKind &&
          candidate.appProperties?.sourceMd5 === props.sourceMd5 &&
          ((candidate.appProperties?.completion !== "partial" && artifactOrder(candidate) >= artifactOrder(meta)) ||
            (candidate.appProperties?.operationId === props.operationId && candidate.appProperties?.resumable === "false" &&
              (candidate.createdTime || "") > (meta.createdTime || ""))));
      return { id: props?.artifactId || "", kind: props?.artifactKind || "",
        completion: partial ? "partial" as const : "complete" as const,
        sourceMd5: props?.sourceMd5 || "", createdAt: meta.modifiedTime || "", recordId: meta.id,
        ...(resumable ? { resumeOperationId: props.operationId } : {}) };
    })
    .filter((item) => /^[0-9a-f-]{36}$/i.test(item.id));
}

export async function readerLearningResources(principal: { accessToken: string; sub: string }, documentId: string) {
  const files = await artifactFiles(principal.accessToken, documentId);
  const artifacts = artifactItems(files);
  const recoverable: RecoverableGeneration[] = [];
  let incomplete = false;
  const seen = new Set<string>();
  try {
    const operations: AppDataMeta[] = [];
    let pageToken: string | undefined;
    for (let page = 0; page < 10; page++) {
      const result = await listAppData(principal.accessToken, { kind: "generation", documentId,
        pageSize: 100, orderBy: "createdTime desc", ...(pageToken ? { pageToken } : {}) });
      operations.push(...result.files || []);
      pageToken = result.nextPageToken;
      if (!pageToken) break;
    }
    if (pageToken) incomplete = true;
    for (const meta of operations) {
      const props = meta.appProperties;
      const id = props?.operationId, sourceMd5 = props?.sourceMd5;
      if (!id || !sourceMd5 || !/^[0-9a-f-]{36}$/i.test(id) || !/^[0-9a-f]{32}$/i.test(sourceMd5) ||
          props?.documentId !== documentId || !meta.createdTime || meta.name !== `generation-${id}.json`) continue;
      const operation = await readAppData<GenerationOperation>(principal.accessToken, meta.id);
      if (operation?.schema === 2) {
        if (operation.kind !== "quiz" || files.some(a => a.appProperties?.operationId === id &&
            a.appProperties.completion === "complete")) continue;
        try {
          const head = await readGeneration(principal.sub, principal.accessToken, { id, documentId, sourceMd5, kind: "quiz" }, meta, true);
          const pdf=await checkedPdf(principal.accessToken, documentId);
          if (head.sectionQuiz && pdf.md5Checksum === sourceMd5 && pdf.version===head.sectionQuiz.revision) {
            const { loadKnowledge } = await import("./knowledge-store");
            await loadKnowledge(principal, head, head.knowledge!);
            recoverable.push({ id, kind: "quiz", sourceMd5 });
          }
        } catch { incomplete = true; }
        continue;
      }
      if (operation?.schema !== 1 || operation.subject !== principal.sub || operation.id !== id ||
          operation.documentId !== documentId || operation.sourceMd5 !== sourceMd5 || !["quiz", "summary"].includes(operation.kind)) continue;
      const scope = `${sourceMd5}:${operation.kind}`;
      if (seen.has(scope) || files.some((artifact) => {
        const stored = artifact.appProperties;
        return stored?.sourceMd5 === sourceMd5 && stored.artifactKind === operation.kind &&
          (stored.operationId === id && (stored.completion !== "partial" || stored.resumable === "false") ||
            stored.completion !== "partial" && artifactOrder(artifact) >= `${meta.createdTime}|${id}`);
      })) continue;
      const { files: maps = [] } = await listAppData(principal.accessToken, { kind: "map", documentId, operationId: id, pageSize: 1 });
      const savedMap = maps.some(({ appProperties }) => appProperties?.kind === "map" && appProperties.operationId === id &&
        appProperties.documentId === documentId && appProperties.sourceMd5 === sourceMd5);
      if (!savedMap && !await hasRecoverableInferenceCheckpoint(principal, { operationId: id, documentId, sourceMd5 })) continue;
      recoverable.push({ id, kind: operation.kind, sourceMd5 });
      seen.add(scope);
    }
  } catch { incomplete = true; console.warn("ai_generation_discovery_deferred"); }
  return { artifacts, recoverable, ...(incomplete ? { incomplete: true } : {}) };
}

async function savedPublication(accessToken: string,
  input: Pick<GenerationOperation, "id" | "documentId" | "sourceMd5" | "kind">): Promise<ArtifactRecord | null> {
  if (!input || !/^[0-9a-f-]{36}$/i.test(input.id) || !["summary", "quiz"].includes(input.kind)) return null;
  let found:ArtifactRecord|null=null;
  for (const key of [input.id, `${input.id}:complete`]) {
    const id = artifactIdFor(key);
    const meta = await findAppData(accessToken, `artifact-${id}.json`, {unique:true});
    if (!meta || meta.appProperties?.kind !== "artifact" || meta.appProperties.completion === "partial" ||
        meta.appProperties.documentId !== input.documentId || meta.appProperties.sourceMd5 !== input.sourceMd5) continue;
    const artifact = await readAppData<ArtifactRecord>(accessToken, meta.id);
    checkSectionBank(artifact,meta);
    if (artifact.id === id && artifact.kind === input.kind && artifact.completion === "complete" &&
        artifact.documentId === input.documentId && artifact.sourceMd5 === input.sourceMd5 &&
        artifact.generation?.operationId === input.id) {
      await getDocumentRecord(accessToken, input.documentId);
      if(found) throw staleRead();
      found=artifact;
    }
  }
  return found;
}

export async function publishedGeneration(accessToken: string,
  input: Pick<GenerationOperation, "id" | "documentId" | "sourceMd5" | "kind">): Promise<ArtifactRecord | null> {
  const artifact = await savedPublication(accessToken,input);
  if (!artifact) return null;
  const file = await checkedPdf(accessToken,input.documentId);
  if (file.md5Checksum !== input.sourceMd5) throw new AppError(409, "PDF đã thay đổi. Mở lại tài liệu trước khi tạo học liệu.");
  return artifact;
}

export async function savedSectionHistory(accessToken: string, op: GenerationOperation) {
  if (op.kind !== "quiz" || op.sectionQuiz?.version !== "section-v1") throw new AppError(409,"Lượt này dùng phiên bản khác.");
  const artifact=await savedPublication(accessToken,op);
  if (!artifact?.sectionProof || artifact.sectionProof.scope !== op.sectionQuiz.scope)
    throw new AppError(409,"Chưa xác nhận bản đã công bố.");
  return artifact;
}

// A preflight can detect already newer work. A concurrent write can still race
// it, so committed artifacts stay immutable and readers apply operation order.
async function assertGenerationIsCurrent(accessToken: string, candidate: ArtifactRecord): Promise<void> {
  const generation = candidate.generation;
  if (!generation) return;
  let files: AppDataMeta[];
  try { files = await artifactFiles(accessToken, candidate.documentId); }
  catch { console.warn("artifact_preflight_deferred", { kind: candidate.kind }); return; }
  const rank = `${generation.startedAt}|${generation.operationId}`;
  const newer = files.some((meta) => meta.appProperties?.artifactKind === candidate.kind &&
    meta.appProperties?.sourceMd5 === candidate.sourceMd5 &&
    meta.appProperties?.completion !== "partial" && artifactOrder(meta) > rank);
  if (newer) {
    throw new AppError(409, "Một lần tạo mới hơn đã hoàn tất trên thiết bị khác. Mở học liệu hiện hành để tiếp tục.", "GENERATION_SUPERSEDED");
  }
}

type SourceOperation = Pick<GenerationOperation,"id"|"documentId"|"sourceMd5"|"kind">;
const staleRead = () => new AppError(409,"Mã lưu trữ hoặc nội dung trên Drive đã thay đổi. Hãy mở lại học liệu.");

// Follow the same immutable child pointers as publishImmutableAppData, without
// allocating a missing node. A delayed list is never authority to fork the tree.
async function assignedFile(token:string, documentId:string, root:string, name:string) {
  const digest=createHash("sha256").update(name).digest();
  const seen=new Set<string>();
  let id=root;
  for (let depth=0;depth<12;depth++) {
    if (!validSourceId(id) || seen.has(id)) throw staleRead();
    seen.add(id);
    const meta=await appDataMetadata(token,id);
    if (!meta) return null;
    const props=meta.appProperties;
    if (meta.id!==id || props?.publicationRoot!==root || props.documentId!==documentId ||
        !["artifact","knowledge","generation-assignment"].includes(props.kind)) throw staleRead();
    if (meta.name===name) return meta;
    id=props["slot"+(digest[depth]&7)];
  }
  throw staleRead();
}

async function registrationPin(subject:string,token:string,documentId:string) {
  const {meta}=await getDocumentRecord(token,documentId,subject);
  let root=meta.appProperties?.publicationRoot;
  if (!root) {
    const legacy=await findAppData(token,"publication-root-"+meta.id+".json",{unique:true});
    if(legacy) {
      root=legacy.appProperties?.publicationRoot;
      if(!root || legacy.appProperties?.kind!=="publication-root" || legacy.appProperties.documentId!==documentId ||
          !isDeepStrictEqual(await readAppData(token,legacy.id),{schema:1,documentId,publicationRoot:root})) throw staleRead();
    }
  }
  return {id:meta.id,root};
}

async function assignedHead(token:string,input:SourceOperation,root:string|undefined) {
  const name="generation-assignment-"+input.id+".json";
  const listed=await findAppData(token,name,{unique:true});
  const assigned=root ? await assignedFile(token,input.documentId,root,name) : null;
  if(listed && listed.id!==assigned?.id) throw staleRead();
  const headName="generation-"+input.id+".json";
  const indexed=await findAppData(token,headName,{unique:true});
  if(!assigned) {
    if(indexed) throw staleRead();
    return null;
  }
  const value=await readAppData<{schema:number;headId:string;publicationRoot:string;fingerprint:string}>(token,assigned.id);
  const props=assigned.appProperties;
  if(props?.kind!=="generation-assignment" || props.sourceMd5!==input.sourceMd5 ||
      value?.schema!==1 || !validSourceId(value.headId) || !validSourceId(value.publicationRoot) ||
      value.headId===value.publicationRoot || !value.fingerprint || value.fingerprint!==props.fingerprint ||
      indexed && indexed.id!==value.headId) throw staleRead();
  const physical=await appDataMetadata(token,value.headId);
  if(!physical || physical.id!==value.headId || physical.appProperties?.publicationRoot!==value.publicationRoot) throw staleRead();
  return physical;
}
export async function existingSectionOperation(subject:string,token:string,input:SourceOperation) {
  if(!/^[0-9a-f-]{36}$/i.test(input.id) || input.kind!=="quiz") throw staleRead();
  const pin=await registrationPin(subject,token,input.documentId);
  const meta=await assignedHead(token,input,pin.root);
  if(!meta) return null;
  const op=await readGeneration(subject,token,input,meta,true);
  if(op.schema!==2 || !op.sectionQuiz) throw staleRead();
  return op;
}

// Historical access still needs an intact, signed source snapshot. Only the
// primary PDF of a v1 publication may have advanced to another revision.
export async function sectionReadPin(subject:string,token:string,op:GenerationOperation,bank:ArtifactRecord) {
  const doc=await registrationPin(subject,token,op.documentId);
  const meta=await assignedHead(token,op,doc.root);
  const root=meta?.appProperties?.publicationRoot;
  if(!meta || !root || !isDeepStrictEqual(await readGeneration(subject,token,op,meta,true),op)) throw staleRead();
  const name="artifact-"+bank.id+".json";
  const physical=await assignedFile(token,op.documentId,root,name);
  const indexed=await findAppData(token,name,{unique:true});
  if(!physical || physical.id!==indexed?.id || physical.appProperties?.artifactId!==bank.id ||
      !isDeepStrictEqual(await getArtifact(token,bank.id),bank)) throw staleRead();
  const evidence=await sectionKnowledgeEvidence(subject,token,op,doc);
  return {doc,head:meta.id,root,bank:physical.id,evidence};
}

// Bind physical Knowledge versions separately from the logical Section contract.
export async function sectionKnowledgeEvidence(subject:string,token:string,op:GenerationOperation,
  registration?:Awaited<ReturnType<typeof registrationPin>>) {
  const doc=registration??await registrationPin(subject,token,op.documentId);
  const source=op.knowledge;
  if(!source || !Array.isArray(source.peers) || source.peers.length>4 ||
      new Set([source.id,...source.peers]).size!==source.peers.length+1) throw staleRead();
  const evidence=await Promise.all([source.id,...source.peers].map(async(id,i)=>{
    if(!/^[a-f0-9]{64}$/.test(id)) throw staleRead();
    const filename="knowledge-"+id+".json";
    const file=await findAppData(token,filename,{unique:true});
    const props=file?.appProperties;
    if(!file || props?.kind!=="knowledge" || props.knowledgeId!==id || !props.documentId || !props.sourceMd5) throw staleRead();
    const saved=await readAppData<{body:Knowledge;signature:string}>(token,file.id);
    const body=saved?.body;
    if(!body || body.subject!==subject || body.format!==knowledgeFormat || body.id!==id ||
        body.documentId!==props.documentId || body.sourceMd5!==props.sourceMd5 ||
        !saved.signature || !verifyMap(body,saved.signature)) throw staleRead();
    if(!i && (body.documentId!==op.documentId || body.sourceMd5!==op.sourceMd5)) throw staleRead();
    const registration=i ? await registrationPin(subject,token,body.documentId) : doc;
    if(!registration.root || (await assignedFile(token,body.documentId,registration.root,filename))?.id!==file.id) throw staleRead();
    const pdf=await checkedPdf(token,body.documentId);
    if(!pdf.version || i && pdf.md5Checksum!==body.sourceMd5) throw staleRead();
    return {id,documentId:body.documentId,record:file.id,signature:saved.signature,registration,
      revision:pdf.version,md5:pdf.md5Checksum};
  }));
  if(new Set(evidence.map(item=>item.documentId)).size!==evidence.length) throw staleRead();
  return evidence;
}

export async function beginGeneration(subject: string, accessToken: string,
  input: Pick<GenerationOperation, "id" | "documentId" | "sourceMd5" | "kind">, requireExisting = false,
  understandingFormat?: GenerationOperation["understandingFormat"],
  executionPlan?: GenerationOperation["executionPlan"],
  quizProfile?: GenerationOperation["quizProfile"],
  options: Pick<GenerationOperation, "quizBudget" | "summaryVerification" | "sourceFormat" | "knowledge" | "academicProfile" | "sectionQuiz" | "sectionReading" | "quizEvidence"> = {}): Promise<GenerationOperation> {
  if (!input || !/^[0-9a-f-]{36}$/i.test(input.id) || !["summary", "quiz"].includes(input.kind)) throw new AppError(400, "Yêu cầu tạo học liệu không hợp lệ.");
  await getDocumentRecord(accessToken, input.documentId);
  const file = await checkedPdf(accessToken, input.documentId);
  if (file.md5Checksum !== input.sourceMd5) throw new AppError(409, "PDF đã thay đổi. Mở lại tài liệu trước khi tạo học liệu.");
  const name = `generation-${input.id}.json`;
  let meta = options.sectionQuiz
    ? await assignedHead(accessToken,input,(await registrationPin(subject,accessToken,input.documentId)).root)
    : await findAppData(accessToken,name,{unique:true});
  if (!meta) {
    if (requireExisting) throw new AppError(409, "Phiên này không còn bước xử lý để tiếp tục. Các học liệu đã lưu vẫn mở được.", "GENERATION_EXPIRED");
    const { id, documentId, sourceMd5, kind } = input;
    const record: GenerationOperation = { schema: options.sectionQuiz ? 2 : 1, id, documentId, sourceMd5, kind, subject,
      ...(options.sectionQuiz ? { sectionQuiz: options.sectionQuiz } : {}),
      ...(options.sectionReading ? { sectionReading: options.sectionReading } : {}),
      ...(options.academicProfile ? { academicProfile: options.academicProfile } : {}),
      ...(options.sourceFormat ? { sourceFormat: options.sourceFormat } : {}),
      ...(options.knowledge ? { knowledge: options.knowledge } : {}),
      ...(understandingFormat ? { understandingFormat } : {}),
      ...(executionPlan ? { executionPlan } : {}),
      ...(quizProfile && kind === "quiz" ? { quizProfile } : {}),
      ...(options.quizEvidence && kind === "quiz" ? { quizEvidence: options.quizEvidence } : {}),
      ...(options.quizBudget && kind === "quiz" ? { quizBudget: options.quizBudget } : {}),
      ...(options.summaryVerification && kind === "summary" ? { summaryVerification: options.summaryVerification } : {}),
      ...(understandingFormat && !executionPlan && kind === "quiz" ? { quizPlan: QUIZ_PLAN_REVISION } : {}),
      startedAt: new Date().toISOString() };
    const { headId, publicationRoot } = await reserveGeneration(accessToken, record);
    if (record.schema === 2) record.headSignature = signMap({ headId, publicationRoot, record: { ...record } });
    const properties = { kind: "generation", documentId, sourceMd5, operationId: id, publicationRoot };
    try {
      const created = await createAppData(accessToken, name, record, properties, "", headId);
      if (created.id !== headId) throw new AppError(409, "Mã phiên Drive không khớp.");
    } catch (error) {
      // A competing worker or a lost response may have committed this exact ID.
      if (error instanceof AppError && error.code !== "DRIVE_ID_CONFLICT" && error.status < 500) throw error;
    }
    meta = await findAppData(accessToken, name, { unique: true });
    // Only Section has the signed physical head to validate independently.
    if(!meta && record.schema===2)meta=await appDataMetadata(accessToken,headId);
    if (!meta) throw new AppError(503, "Chưa xác nhận được phiên trên Drive. Hãy thử lại cùng lượt tạo.");
    if (meta.id !== headId || meta.appProperties?.publicationRoot !== publicationRoot)
      throw new AppError(409, "Mã phiên Drive không khớp.");
    const confirmed = await readGeneration(subject, accessToken, input, meta, !!options.sectionQuiz);
    if (record.schema === 2) record.headSignature = confirmed.headSignature;
    if (!isDeepStrictEqual(confirmed, JSON.parse(JSON.stringify({ ...record, startedAt: confirmed.startedAt }))))
      throw new AppError(409, "Nội dung phiên lưu trên Drive không khớp với yêu cầu.");
    return confirmed;
  }
  const existing=await readGeneration(subject,accessToken,input,meta,requireExisting || !!options.sectionQuiz);
  if (options.sectionQuiz && (!isDeepStrictEqual(existing.sectionQuiz,options.sectionQuiz) ||
      !isDeepStrictEqual(existing.knowledge,options.knowledge) || !isDeepStrictEqual(existing.quizBudget,options.quizBudget)))
    throw staleRead();
  return existing;
}

export async function sectionOperation(subject: string, token: string, input: Pick<GenerationOperation,"id"|"documentId"|"sourceMd5"|"kind">) {
  if (!/^[0-9a-f-]{36}$/i.test(input.id)) throw new AppError(400, "Mã lượt không hợp lệ.");
  const op = await readGeneration(subject,token,input,await findAppData(token, "generation-" + input.id + ".json", { unique: true }),true);
  if (op.schema !== 2 || !op.sectionQuiz || op.kind !== "quiz") throw new AppError(409,"Lượt này dùng phiên bản khác.");
  return op;
}

export async function generationOperation(subject: string, accessToken: string,
  input: Pick<GenerationOperation, "id" | "documentId" | "sourceMd5" | "kind">): Promise<GenerationOperation> {
  const meta = await findAppData(accessToken, `generation-${input.id}.json`, { unique: true });
  return readGeneration(subject, accessToken, input, meta);
}

async function readGeneration(subject: string, accessToken: string,
  input: Pick<GenerationOperation, "id" | "documentId" | "sourceMd5" | "kind">, meta: AppDataMeta | null, allowSection = false) {
  if (!meta || meta.appProperties?.kind !== "generation") throw new AppError(409, "Phiên tạo học liệu chưa được khởi tạo. Tải lại trang và thử lại.");
  const operation = await readAppData<GenerationOperation>(accessToken, meta.id);
  if (meta.name !== `generation-${input.id}.json` || meta.appProperties.operationId !== input.id ||
      meta.appProperties.documentId !== input.documentId || meta.appProperties.sourceMd5 !== input.sourceMd5 ||
      !(operation?.schema === 1 && !operation.sectionQuiz || allowSection && operation?.schema === 2 && operation.sectionQuiz) ||
      operation.subject !== subject || operation.id !== input.id || operation.documentId !== input.documentId ||
      operation.sourceMd5 !== input.sourceMd5 || operation.kind !== input.kind || !meta.createdTime) {
    throw new AppError(409, "Phiên tạo học liệu không khớp tài khoản hoặc tài liệu.");
  }
  if (operation.schema === 2) {
    const { headSignature, ...record } = operation;
    if (!headSignature || !verifyMap({ headId: meta.id, publicationRoot: meta.appProperties.publicationRoot, record }, headSignature))
      throw new AppError(409,"Không xác thực được phiên theo mục.");
  }
  return { ...operation, startedAt: meta.createdTime };
}

export async function getArtifact(accessToken: string, artifactId: string): Promise<ArtifactRecord> {
  if (!/^[0-9a-f-]{36}$/i.test(artifactId)) throw new AppError(400, "Invalid resource ID.");
  const meta = await findAppData(accessToken, `artifact-${artifactId}.json`,{unique:true});
  if (!meta || meta.appProperties?.kind !== "artifact") throw new AppError(404, "Learning resource not found.");
  const artifact = await readAppData<ArtifactRecord>(accessToken, meta.id);
  checkSectionBank(artifact,meta);
  if (![1, 2].includes(artifact.schema) || artifact.id !== artifactId) throw new AppError(502, "Learning resource is damaged.");
  return artifact;
}

function attemptName(owner: string, bank: string, intent: string) {
  if (!validIntent(intent) || !owner) throw new AppError(409, "Hãy tải lại Margin trước khi nộp.");
  return "attempt-" + signMap(["attempt-v1", owner, bank, intent]);
}

export async function lookupAttempt(token: string, owner: string, bank: string, intent: string) {
  const name = attemptName(owner, bank, intent) + ".json";
  const meta = await findAppData(token, name, { unique: true });
  if (!meta) return null;
  if (meta.appProperties?.kind !== "attempt" || meta.appProperties.artifactId !== bank)
    throw new AppError(409, "Biên nhận không khớp.");
  const record = await readAppData<AttemptRecord>(token, meta.id);
  const { binding, ...payload } = record;
  if (record.intent !== intent || record.artifactId !== bank || !binding || !verifyMap([owner, payload], binding))
    throw new AppError(409, "Biên nhận không khớp.");
  return record;
}

async function saveLegacyAttempt(accessToken: string, attempt: Omit<AttemptRecord, "id" | "createdAt">): Promise<AttemptRecord> {
  const assertCurrent = async () => {
    const current = (await listArtifacts(accessToken, attempt.documentId)).some((item) =>
      item.kind === "quiz" && item.id === attempt.artifactId);
    if (!current) throw new AppError(409, "Bộ câu hỏi này đã được thay thế. Mở bộ hiện hành để làm bài mới.");
  };
  await assertCurrent();
  const full: AttemptRecord = { ...attempt, id: randomUUID(), createdAt: new Date().toISOString() };
  const meta = await createAppData(accessToken, `attempt-${full.id}.json`, full,
    { kind: "attempt", documentId: full.documentId, artifactId: full.artifactId }, "Quiz attempt");
  try { await assertCurrent(); }
  catch (error) {
    // Close the common replacement-during-submit race. Never delete another attempt.
    if (error instanceof AppError && error.status === 409) {
      try { await deleteAppData(accessToken, meta); } catch { console.warn("attempt_cleanup_deferred"); }
      throw error;
    }
    // A successfully saved attempt is still saved when a reconciliation read fails.
  }
  return full;
}

export async function saveAttempt(token: string, attempt: Omit<AttemptRecord, "id" | "createdAt">, owner?: string, md5?: string, guard?:()=>Promise<unknown>) {
  if (!attempt.intent && !owner) return saveLegacyAttempt(token, attempt);
  if (!owner || !md5) throw new AppError(409, "Chưa xác nhận tài khoản hoặc tài liệu.");
  const { documentId, artifactId, intent } = attempt;
  const id = attemptName(owner, artifactId, intent || "");
  const compare = (stored: AttemptRecord) => {
    const { id: physical, createdAt, binding, ...payload } = stored;
    if (!binding || !verifyMap([owner, { ...payload, id: physical, createdAt }], binding) ||
        !isDeepStrictEqual(payload, attempt)) throw new AppError(409, "Lượt nộp này đã có nội dung khác.");
    return stored;
  };
  const prior = await lookupAttempt(token, owner, artifactId, intent!);
  await guard?.();
  if (prior) return compare(prior);
  const current = (await listArtifacts(token, documentId)).some(a => a.kind === "quiz" && a.id === artifactId);
  if (!current) throw new AppError(409, "Bộ câu hỏi đã được thay thế.");
  await guard?.();
  const { headId } = await reserveGeneration(token, { id, documentId, startedAt: "", sourceMd5: md5 });
  await guard?.();
  const payload = { ...attempt, id: randomUUID(), createdAt: new Date().toISOString() };
  const record = { ...payload, binding: signMap([owner, payload]) };
  try {
    const meta = await createAppData(token, id + ".json", record, { kind: "attempt", documentId, artifactId }, "Quiz attempt", headId);
    if (meta.id !== headId) throw new AppError(409, "Sai mã biên nhận.");
  } catch (error) {
    if (error instanceof AppError && error.code !== "DRIVE_ID_CONFLICT" && error.status < 500) throw error;
    try { return compare(await readAppData<AttemptRecord>(token, headId)); }
    catch (readError) { if (readError instanceof AppError && readError.status === 404) throw error; throw readError; }
  }
  return compare(await readAppData<AttemptRecord>(token, headId));
}

export async function listAttempts(accessToken: string, artifactId: string): Promise<AttemptRecord[]> {
  if (!/^[0-9a-f-]{36}$/i.test(artifactId)) throw new AppError(400, "Invalid resource ID.");
  const records:AttemptRecord[]=[];
  const ids=new Set<string>(), names=new Set<string>(), cursors=new Set<string>();
  let pageToken:string|undefined;
  do {
    const result=await listAppData(accessToken,{kind:"attempt",artifactId,pageSize:100,orderBy:"createdTime desc",pageToken});
    for (const meta of result.files??[]) {
      const item=await readAppData<AttemptRecord>(accessToken,meta.id);
      if(!item?.id || ids.has(item.id) || names.has(meta.name) || item.artifactId!==artifactId) throw staleRead();
      ids.add(item.id); names.add(meta.name); records.push(item);
    }
    pageToken=result.nextPageToken;
    if(pageToken && (cursors.has(pageToken) || cursors.size>=99)) throw staleRead();
    if(pageToken)cursors.add(pageToken);
  } while(pageToken);
  return records.filter((item) => [1, 2].includes(item.schema) && item.artifactId === artifactId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { AppDataMeta } from "./google";
import { createAppData, deleteAppData, driveFile, findAppData, generateAppDataIds, listAppData, readAppData, updateAppData } from "./google";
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

export async function getDocumentRecord(accessToken: string, sourceId: string): Promise<{ record: DocumentRecord; meta: AppDataMeta }> {
  if (!validSourceId(sourceId)) throw new AppError(400, "Invalid document ID.");
  const meta = await findAppData(accessToken, documentName(sourceId));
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

export async function importPdf(accessToken: string, sourceId: string) {
  if (!validSourceId(sourceId)) throw new AppError(400, "Invalid Drive file ID.");
  const file = await checkedPdf(accessToken, sourceId);
  const existing = await findAppData(accessToken, documentName(sourceId));
  if (existing) {
    const { record } = await getDocumentRecord(accessToken, sourceId);
    return { item: documentItem(existing), record, file, alreadyImported: true };
  }
  const now = new Date().toISOString();
  const record: DocumentRecord = { schema: 1, sourceId, name: file.name.slice(0, 200), importedAt: now,
    importedMd5: file.md5Checksum!, progress: { page: 1, offset: 0, updatedAt: now } };
  const [publicationRoot] = await generateAppDataIds(accessToken, 1);
  const meta = await createAppData(accessToken, documentName(sourceId), record,
    { kind: "document", documentId: sourceId, importedAt: now, publicationRoot }, record.name);
  return { item: documentItem(meta), record, file, alreadyImported: false };
}

export async function setProgress(accessToken: string, sourceId: string, page: number, offset: number): Promise<void> {
  const { record, meta } = await getDocumentRecord(accessToken, sourceId);
  if (!Number.isInteger(page) || page < 1 || page > 20_000 || !Number.isFinite(offset) || offset < 0 || offset > 1) {
    throw new AppError(400, "Invalid reading position.");
  }
  await updateAppData(accessToken, meta.id, { ...record,
    progress: { page, offset, updatedAt: new Date().toISOString() } } satisfies DocumentRecord);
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

function artifactIdFor(key: string) {
  const hash = createHash("sha256").update(key).digest("hex");
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-${hash.slice(12, 16)}-${hash.slice(16, 20)}-${hash.slice(20, 32)}`;
}

export async function saveArtifact(accessToken: string, artifact: Omit<ArtifactRecord, "id" | "createdAt">,
  operationId?: string): Promise<ArtifactRecord> {
  const id = operationId ? artifactIdFor(operationId) : randomUUID();
  const name = `artifact-${id}.json`;
  if (operationId) {
    const existing = await findAppData(accessToken, name);
    if (existing) {
      if (existing.name !== name || existing.appProperties?.kind !== "artifact" ||
          existing.appProperties.documentId !== artifact.documentId || existing.appProperties.artifactId !== id)
        throw new AppError(409, "Mã lưu trữ không khớp học liệu.");
      const saved = await readAppData<ArtifactRecord>(accessToken, existing.id);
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
  const seen = new Set<string>();
  try {
    const { files: operations = [] } = await listAppData(principal.accessToken, { kind: "generation", documentId,
      pageSize: 12, orderBy: "createdTime desc" });
    for (const meta of operations) {
      const props = meta.appProperties;
      const id = props?.operationId, sourceMd5 = props?.sourceMd5;
      if (!id || !sourceMd5 || !/^[0-9a-f-]{36}$/i.test(id) || !/^[0-9a-f]{32}$/i.test(sourceMd5) ||
          props?.documentId !== documentId || !meta.createdTime || meta.name !== `generation-${id}.json`) continue;
      const operation = await readAppData<GenerationOperation>(principal.accessToken, meta.id);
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
  } catch { console.warn("ai_generation_discovery_deferred"); }
  return { artifacts, recoverable };
}

export async function publishedGeneration(accessToken: string,
  input: Pick<GenerationOperation, "id" | "documentId" | "sourceMd5" | "kind">): Promise<ArtifactRecord | null> {
  if (!input || !/^[0-9a-f-]{36}$/i.test(input.id) || !["summary", "quiz"].includes(input.kind)) return null;
  for (const key of [input.id, `${input.id}:complete`]) {
    const id = artifactIdFor(key);
    const meta = await findAppData(accessToken, `artifact-${id}.json`);
    if (!meta || meta.appProperties?.kind !== "artifact" || meta.appProperties.completion === "partial" ||
        meta.appProperties.documentId !== input.documentId || meta.appProperties.sourceMd5 !== input.sourceMd5) continue;
    const artifact = await readAppData<ArtifactRecord>(accessToken, meta.id);
    if (artifact.id === id && artifact.kind === input.kind && artifact.completion === "complete" &&
        artifact.documentId === input.documentId && artifact.sourceMd5 === input.sourceMd5 &&
        artifact.generation?.operationId === input.id) {
      await getDocumentRecord(accessToken, input.documentId);
      const file = await checkedPdf(accessToken, input.documentId);
      if (file.md5Checksum !== input.sourceMd5) throw new AppError(409, "PDF đã thay đổi. Mở lại tài liệu trước khi tạo học liệu.");
      return artifact;
    }
  }
  return null;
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

export async function beginGeneration(subject: string, accessToken: string,
  input: Pick<GenerationOperation, "id" | "documentId" | "sourceMd5" | "kind">, requireExisting = false,
  understandingFormat?: GenerationOperation["understandingFormat"],
  executionPlan?: GenerationOperation["executionPlan"],
  quizProfile?: GenerationOperation["quizProfile"],
  options: Pick<GenerationOperation, "quizBudget" | "summaryVerification" | "sourceFormat" | "knowledge" | "academicProfile"> = {}): Promise<GenerationOperation> {
  if (!input || !/^[0-9a-f-]{36}$/i.test(input.id) || !["summary", "quiz"].includes(input.kind)) throw new AppError(400, "Yêu cầu tạo học liệu không hợp lệ.");
  await getDocumentRecord(accessToken, input.documentId);
  const file = await checkedPdf(accessToken, input.documentId);
  if (file.md5Checksum !== input.sourceMd5) throw new AppError(409, "PDF đã thay đổi. Mở lại tài liệu trước khi tạo học liệu.");
  const name = `generation-${input.id}.json`;
  let meta = await findAppData(accessToken, name, { unique: true });
  if (!meta) {
    if (requireExisting) throw new AppError(409, "Phiên này không còn bước xử lý để tiếp tục. Các học liệu đã lưu vẫn mở được.", "GENERATION_EXPIRED");
    const { id, documentId, sourceMd5, kind } = input;
    const record: GenerationOperation = { schema: 1, id, documentId, sourceMd5, kind, subject,
      ...(options.academicProfile ? { academicProfile: options.academicProfile } : {}),
      ...(options.sourceFormat ? { sourceFormat: options.sourceFormat } : {}),
      ...(options.knowledge ? { knowledge: options.knowledge } : {}),
      ...(understandingFormat ? { understandingFormat } : {}),
      ...(executionPlan ? { executionPlan } : {}),
      ...(quizProfile && kind === "quiz" ? { quizProfile } : {}),
      ...(options.quizBudget && kind === "quiz" ? { quizBudget: options.quizBudget } : {}),
      ...(options.summaryVerification && kind === "summary" ? { summaryVerification: options.summaryVerification } : {}),
      ...(understandingFormat && !executionPlan && kind === "quiz" ? { quizPlan: QUIZ_PLAN_REVISION } : {}),
      startedAt: new Date().toISOString() };
    const { headId, publicationRoot } = await reserveGeneration(accessToken, record);
    const properties = { kind: "generation", documentId, sourceMd5, operationId: id, publicationRoot };
    try {
      const created = await createAppData(accessToken, name, record, properties, "", headId);
      if (created.id !== headId) throw new AppError(409, "Mã phiên Drive không khớp.");
    } catch (error) {
      // A competing worker or a lost response may have committed this exact ID.
      if (error instanceof AppError && error.code !== "DRIVE_ID_CONFLICT" && error.status < 500) throw error;
    }
    meta = await findAppData(accessToken, name, { unique: true });
    if (!meta) throw new AppError(503, "Chưa xác nhận được phiên trên Drive. Hãy thử lại cùng lượt tạo.");
    if (meta.id !== headId || meta.appProperties?.publicationRoot !== publicationRoot)
      throw new AppError(409, "Mã phiên Drive không khớp.");
    const confirmed = await readGeneration(subject, accessToken, input, meta);
    if (!isDeepStrictEqual(confirmed, JSON.parse(JSON.stringify({ ...record, startedAt: confirmed.startedAt }))))
      throw new AppError(409, "Nội dung phiên lưu trên Drive không khớp với yêu cầu.");
    return confirmed;
  }
  return readGeneration(subject, accessToken, input, meta);
}

export async function generationOperation(subject: string, accessToken: string,
  input: Pick<GenerationOperation, "id" | "documentId" | "sourceMd5" | "kind">): Promise<GenerationOperation> {
  const meta = await findAppData(accessToken, `generation-${input.id}.json`, { unique: true });
  return readGeneration(subject, accessToken, input, meta);
}

async function readGeneration(subject: string, accessToken: string,
  input: Pick<GenerationOperation, "id" | "documentId" | "sourceMd5" | "kind">, meta: AppDataMeta | null) {
  if (!meta || meta.appProperties?.kind !== "generation") throw new AppError(409, "Phiên tạo học liệu chưa được khởi tạo. Tải lại trang và thử lại.");
  const operation = await readAppData<GenerationOperation>(accessToken, meta.id);
  if (meta.name !== `generation-${input.id}.json` || meta.appProperties.operationId !== input.id ||
      meta.appProperties.documentId !== input.documentId || meta.appProperties.sourceMd5 !== input.sourceMd5 ||
      operation?.schema !== 1 || operation.subject !== subject || operation.id !== input.id || operation.documentId !== input.documentId ||
      operation.sourceMd5 !== input.sourceMd5 || operation.kind !== input.kind || !meta.createdTime) {
    throw new AppError(409, "Phiên tạo học liệu không khớp tài khoản hoặc tài liệu.");
  }
  return { ...operation, startedAt: meta.createdTime };
}

export async function getArtifact(accessToken: string, artifactId: string): Promise<ArtifactRecord> {
  if (!/^[0-9a-f-]{36}$/i.test(artifactId)) throw new AppError(400, "Invalid resource ID.");
  const meta = await findAppData(accessToken, `artifact-${artifactId}.json`);
  if (!meta || meta.appProperties?.kind !== "artifact") throw new AppError(404, "Learning resource not found.");
  const artifact = await readAppData<ArtifactRecord>(accessToken, meta.id);
  if (![1, 2].includes(artifact.schema) || artifact.id !== artifactId) throw new AppError(502, "Learning resource is damaged.");
  return artifact;
}

export async function saveAttempt(accessToken: string, attempt: Omit<AttemptRecord, "id" | "createdAt">): Promise<AttemptRecord> {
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

export async function listAttempts(accessToken: string, artifactId: string): Promise<AttemptRecord[]> {
  if (!/^[0-9a-f-]{36}$/i.test(artifactId)) throw new AppError(400, "Invalid resource ID.");
  const result = await listAppData(accessToken, { kind: "attempt", artifactId, pageSize: 10, orderBy: "createdTime desc" });
  const records = await Promise.all((result.files || []).map((meta) => readAppData<AttemptRecord>(accessToken, meta.id)));
  return records.filter((item) => [1, 2].includes(item.schema) && item.artifactId === artifactId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

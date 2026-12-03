import { AppError } from "./errors";
import { deleteTemporaryAppData, listAppData, type AppDataMeta } from "./google";
import { getArtifact } from "./store";

export async function cleanupCompletedOperation(accessToken: string, input: {
  artifactId: string; operationId: string; documentId: string; sourceMd5: string;
}): Promise<{ deleted: number; failed: number }> {
  if (!input || !/^[0-9a-f-]{36}$/i.test(input.artifactId || "") ||
      !/^[0-9a-f-]{36}$/i.test(input.operationId || "") ||
      !/^[a-f0-9]{32}$/i.test(input.sourceMd5 || "") ||
      typeof input.documentId !== "string") throw new AppError(400, "Yêu cầu dọn bản ghi tạm không hợp lệ.");
  const artifact = await getArtifact(accessToken, input.artifactId);
  if (artifact.completion !== "complete" || artifact.generation?.operationId !== input.operationId ||
      artifact.documentId !== input.documentId || artifact.sourceMd5 !== input.sourceMd5 ||
      artifact.coveredThroughPage !== artifact.pageCount) {
    throw new AppError(409, "Chỉ dọn bản ghi tạm sau khi học liệu hoàn chỉnh đã lưu đúng PDF.");
  }
  const scope = { operationId: input.operationId, documentId: input.documentId, sourceMd5: input.sourceMd5 };
  const files: AppDataMeta[] = [];
  let pageToken: string | undefined;
  do {
    const page = await listAppData(accessToken, { operationId: input.operationId,
      documentId: input.documentId, pageSize: 1000, pageToken });
    files.push(...page.files || []);
    pageToken = page.nextPageToken;
    if (files.length > 1000) throw new AppError(409, "Quá nhiều bản ghi tạm trong một phiên.");
  } while (pageToken);
  const owned = files.filter((meta) => ["map", "semantic-understanding", "generation-checkpoint", "generation"].includes(meta.appProperties?.kind || "") &&
    meta.appProperties?.sourceMd5 === input.sourceMd5 && meta.appProperties?.operationId === input.operationId);
  let deleted = 0;
  let failed = 0;
  for (let offset = 0; offset < owned.length; offset += 5) {
    const settled = await Promise.allSettled(owned.slice(offset, offset + 5).map((meta) =>
      deleteTemporaryAppData(accessToken, meta, scope)));
    for (const result of settled) { if (result.status === "fulfilled") deleted++; else failed++; }
  }
  return { deleted, failed };
}

// Only a new generation starts this bounded sweep. A recent write by any device
// keeps the whole operation recoverable, even when its start time is old.
const ABANDONED_AFTER_MS = 30 * 24 * 60 * 60 * 1000;
export async function cleanupAbandonedOperations(accessToken: string, documentId: string,
  activeOperationId: string, now = Date.now()): Promise<{ deleted: number; failed: number }> {
  const candidates = await listAppData(accessToken, { kind: "generation", documentId,
    pageSize: 100, orderBy: "createdTime asc" });
  let deleted = 0;
  let failed = 0;
  let inspected = 0;
  for (const operation of candidates.files || []) {
    const props = operation.appProperties;
    const operationId = props?.operationId;
    const sourceMd5 = props?.sourceMd5;
    if (!operationId || operationId === activeOperationId ||
        !/^[0-9a-f-]{36}$/i.test(operationId) || !/^[a-f0-9]{32}$/i.test(sourceMd5 || "") ||
        props?.documentId !== documentId || !olderThan(operation.modifiedTime || operation.createdTime, now)) continue;
    if (++inspected > 3) break;
    const files: AppDataMeta[] = [];
    let pageToken: string | undefined;
    do {
      const page = await listAppData(accessToken, { operationId, documentId, pageSize: 1000, pageToken });
      files.push(...page.files || []);
      pageToken = page.nextPageToken;
    } while (pageToken && files.length <= 1000);
    if (pageToken || files.length > 1000 || files.some((meta) =>
      ["map", "semantic-understanding", "generation-checkpoint", "generation"].includes(meta.appProperties?.kind || "") &&
      meta.appProperties?.operationId === operationId && !olderThan(meta.modifiedTime || meta.createdTime, now))) continue;
    const scope = { operationId, documentId, sourceMd5: sourceMd5! };
    const owned = files.filter((meta) => ["map", "semantic-understanding", "generation-checkpoint", "generation"].includes(meta.appProperties?.kind || "") &&
      meta.appProperties?.operationId === operationId && meta.appProperties?.documentId === documentId &&
      meta.appProperties?.sourceMd5 === sourceMd5);
    for (let offset = 0; offset < owned.length; offset += 5) {
      const settled = await Promise.allSettled(owned.slice(offset, offset + 5).map((meta) =>
        deleteTemporaryAppData(accessToken, meta, scope)));
      for (const result of settled) { if (result.status === "fulfilled") deleted++; else failed++; }
    }
  }
  return { deleted, failed };
}

function olderThan(value: string | undefined, now: number): boolean {
  const time = Date.parse(value || "");
  return Number.isFinite(time) && now - time > ABANDONED_AFTER_MS;
}

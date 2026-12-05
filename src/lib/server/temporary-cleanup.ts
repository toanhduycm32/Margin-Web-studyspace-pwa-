import { createHash } from "node:crypto";
import { AppError } from "./errors";
import { deleteTemporaryAppData, listAppData, type AppDataMeta } from "./google";
import { generationOperation, getArtifact } from "./store";

type OperationScope = { operationId: string; documentId: string; sourceMd5: string };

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
  const files = await temporaryFiles(accessToken, scope);
  return deleteRecords(accessToken, files.filter((meta) =>
    ["map", "semantic-understanding", "generation-checkpoint", "generation"].includes(meta.appProperties?.kind || "")), scope);
}

async function temporaryFiles(accessToken: string, scope: OperationScope) {
  const files: AppDataMeta[] = [];
  let pageToken: string | undefined;
  do {
    const page = await listAppData(accessToken, { operationId: scope.operationId,
      documentId: scope.documentId, pageSize: 1000, pageToken });
    files.push(...page.files || []);
    pageToken = page.nextPageToken;
    if (files.length > 1000) throw new AppError(409, "Quá nhiều bản ghi tạm trong một phiên.");
  } while (pageToken);
  return files.filter(({ appProperties }) => appProperties?.sourceMd5 === scope.sourceMd5 &&
    appProperties?.operationId === scope.operationId && appProperties?.documentId === scope.documentId);
}

async function deleteRecords(accessToken: string, owned: AppDataMeta[], scope: OperationScope) {
  let deleted = 0;
  let failed = 0;
  for (let offset = 0; offset < owned.length; offset += 5) {
    const settled = await Promise.allSettled(owned.slice(offset, offset + 5).map((meta) =>
      deleteTemporaryAppData(accessToken, meta, scope)));
    for (const result of settled) { if (result.status === "fulfilled") deleted++; else failed++; }
  }
  return { deleted, failed };
}

export async function clearQuizUnderstanding(principal: { sub: string; accessToken: string }, scope: OperationScope) {
  if (!scope || !/^[0-9a-f-]{36}$/i.test(scope.operationId || "") || !/^[a-f0-9]{32}$/i.test(scope.sourceMd5 || "") ||
      typeof scope.documentId !== "string") throw new AppError(400, "Yêu cầu dọn bản hiểu không hợp lệ.");
  const operation = await generationOperation(principal.sub, principal.accessToken, { ...scope, id: scope.operationId, kind: "quiz" });
  if (!operation.understandingFormat) throw new AppError(409, "Lượt cũ này cần giữ bản hiểu để phục hồi.");
  const files = await temporaryFiles(principal.accessToken, scope);
  const checkpointNames = files.filter(({ appProperties }) => appProperties?.kind === "generation-checkpoint").map(({ name }) => name);
  const understands = files.filter(({ appProperties, name }) => appProperties?.kind === "semantic-understanding" &&
    name.startsWith(`semantic-${scope.operationId}-`));
  const safe = understands.filter(({ name }) => {
    const prefix = `checkpoint-${createHash("sha256").update(name).digest("hex")}-`;
    return checkpointNames.some((checkpoint) => checkpoint.startsWith(prefix));
  });
  const result = await deleteRecords(principal.accessToken, safe, scope);
  const remaining = (await temporaryFiles(principal.accessToken, scope))
    .filter(({ appProperties }) => appProperties?.kind === "semantic-understanding").length;
  return { ...result, remaining };
}

// On a fresh start, retry cleanup only for operations with a confirmed full
// artifact. Age alone cannot tell whether a suspended tab will resume.
export async function cleanupPublishedOperations(accessToken: string, documentId: string,
  activeOperationId: string): Promise<{ deleted: number; failed: number }> {
  const operations = (await listAppData(accessToken, { kind: "generation", documentId, pageSize: 100 })).files || [];
  const candidates = new Map(operations.flatMap((meta) => {
    const props = meta.appProperties;
    return props?.documentId === documentId && props.operationId && props.operationId !== activeOperationId
      ? [[props.operationId, props.sourceMd5] as const] : [];
  }));
  const result = { deleted: 0, failed: 0 };
  if (!candidates.size) return result;
  const artifacts = (await listAppData(accessToken, { kind: "artifact", documentId, pageSize: 100,
    orderBy: "createdTime desc" })).files || [];
  let inspected = 0;
  for (const artifact of artifacts) {
    const props = artifact.appProperties;
    if (!props?.operationId || !props.artifactId || props.completion !== "complete" ||
        props.documentId !== documentId || !props.sourceMd5 || candidates.get(props.operationId) !== props.sourceMd5) continue;
    candidates.delete(props.operationId);
    if (++inspected > 3) break;
    try {
      const cleanup = await cleanupCompletedOperation(accessToken, { artifactId: props.artifactId,
        operationId: props.operationId, documentId, sourceMd5: props.sourceMd5 });
      result.deleted += cleanup.deleted;
      result.failed += cleanup.failed;
    } catch { result.failed++; }
  }
  return result;
}

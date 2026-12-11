import { createHash } from "node:crypto";
import { signMap, verifyMap } from "./crypto";
import { createAppData, findAppData, listAppData, readAppData } from "./google";
import { AppError } from "./errors";
import type { CheckpointStore, CheckpointValue } from "./generation-checkpoints";

type Record = { schema: 1; kind: "generation-checkpoint"; subject: string; scope: string;
  key: string; value: CheckpointValue };
type CheckpointEnvelope = { record: Record; signature: string };
type Scope = { documentId: string; sourceMd5: string; operationId: string };
type Principal = { sub: string; accessToken: string };

function checkpointName(scopeHash: string, key: string) {
  return `checkpoint-${scopeHash}-${createHash("sha256").update(key).digest("hex")}.json`;
}

// This lists operations that have a saved response even when the first map
// has not been built. Replaying the exact request still validates its identity.
export async function hasRecoverableInferenceCheckpoint(principal: Principal, scope: Scope): Promise<boolean> {
  const { files = [] } = await listAppData(principal.accessToken, { kind: "generation-checkpoint",
    operationId: scope.operationId, documentId: scope.documentId, pageSize: 8, orderBy: "createdTime desc" });
  for (const meta of files) {
    const props = meta.appProperties;
    if (props?.kind !== "generation-checkpoint" || props.documentId !== scope.documentId ||
        props.sourceMd5 !== scope.sourceMd5 || props.operationId !== scope.operationId) continue;
    const envelope = await readAppData<CheckpointEnvelope>(principal.accessToken, meta.id);
    const record = envelope?.record;
    if (record?.schema === 1 && record.kind === "generation-checkpoint" && record.subject === principal.sub &&
        typeof record.scope === "string" && /^[a-f0-9]{64}$/u.test(record.scope) && typeof record.key === "string" &&
        /^(?:policy-[a-f0-9]{64}-)?round-[0-2]-inference-[a-f0-9]{64}$/u.test(record.key) &&
        typeof record.value?.content === "string" && record.value.content.trim() && record.value.exhausted === undefined &&
        (record.value.model === undefined || typeof record.value.model === "string") &&
        meta.name === checkpointName(record.scope, record.key) &&
        typeof envelope.signature === "string" && verifyMap(record, envelope.signature)) return true;
  }
  return false;
}

export function driveCheckpointStore(principal: Principal, scope: string,
  documentId: string, sourceMd5: string, operationId: string): CheckpointStore {
  const scopeHash = createHash("sha256").update(scope).digest("hex");
  const name = (key: string) => checkpointName(scopeHash, key);
  return {
    async read(key) {
      const meta = await findAppData(principal.accessToken, name(key));
      if (!meta) return null;
      if (meta.appProperties?.kind !== "generation-checkpoint" || meta.appProperties.documentId !== documentId ||
          meta.appProperties.sourceMd5 !== sourceMd5 ||
          (meta.appProperties.operationId !== undefined && meta.appProperties.operationId !== operationId))
        throw new AppError(502, "Bước xử lý đã lưu không khớp tài liệu hoặc lượt tạo.");
      const saved = await readAppData<CheckpointEnvelope>(principal.accessToken, meta.id);
      const record = saved?.record;
      if (!record || typeof saved.signature !== "string" || !verifyMap(record, saved.signature) ||
          record.schema !== 1 || record.kind !== "generation-checkpoint" || record.subject !== principal.sub ||
          record.scope !== scopeHash || record.key !== key || typeof record.value?.content !== "string" ||
          (record.value.model !== undefined && typeof record.value.model !== "string") ||
          (record.value.exhausted !== undefined && record.value.exhausted !== true)) {
        throw new AppError(502, "Bước xử lý đã lưu không qua kiểm tra toàn vẹn.");
      }
      return record.value;
    },
    async write(key, value) {
      const record: Record = { schema: 1, kind: "generation-checkpoint", subject: principal.sub,
        scope: scopeHash, key, value };
      await createAppData(principal.accessToken, name(key), { record, signature: signMap(record) },
        { kind: "generation-checkpoint", documentId, sourceMd5, operationId });
    },
  };
}

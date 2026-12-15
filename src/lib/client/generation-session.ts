import type { ArtifactRecord } from "../shared/types";
import { usesDirectExaminationScope } from "../shared/quiz";

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;
const operationIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// A browser can throw on the storage property itself, before getItem is called.
const unavailableStorage: StorageLike = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
export function generationStorage(): [StorageLike, StorageLike] {
  let persistent = unavailableStorage, tab = unavailableStorage;
  try { persistent = window.localStorage; } catch { /* Browser storage is disabled. */ }
  try { tab = window.sessionStorage; } catch { /* Server checkpoints are unaffected. */ }
  return [persistent, tab];
}

export function generationKey(email: string, rule: string, documentId: string, md5: string, kind: string) {
  return `margin-ai-${email}-${rule}-${documentId}-${md5}-${kind}`;
}

export function artifactResumeOperation(
  artifact: Pick<ArtifactRecord, "id" | "sourceMd5" | "completion" | "resumable" | "generation"> &
    Partial<Pick<ArtifactRecord, "kind" | "createdAt" | "coveredThroughPage" | "pageCount" | "educationalCoverage" |
      "focusedRecoveryUsed" | "focusedChoiceReviewVersion">> | null,
  listed: Array<{ id: string; resumeOperationId?: string; kind?: string; sourceMd5?: string;
    completion?: "complete" | "partial"; createdAt?: string }>, sourceMd5: string | undefined) {
  if (!artifact || artifact.completion !== "partial" || artifact.sourceMd5 !== sourceMd5) return;
  const item = listed.find(({ id }) => id === artifact.id);
  if (artifact.resumable === false) {
    if (artifact.educationalCoverage?.budget) return;
    // Reopen an old V6 file only when its unresolved work has a new verifier.
    const remaining = artifact.educationalCoverage?.remaining;
    if (artifact.kind !== "quiz" || !remaining?.length ||
        !artifact.pageCount || artifact.coveredThroughPage !== artifact.pageCount || !artifact.generation) return;
    if (artifact.focusedRecoveryUsed && (artifact.focusedChoiceReviewVersion || remaining.length !== 1 ||
        !usesDirectExaminationScope(remaining[0].objective))) return;
    const current = listed.filter((candidate) => candidate.kind === "quiz" && candidate.sourceMd5 === sourceMd5);
    if (current.find((candidate) => candidate.completion === "partial")?.id === artifact.id &&
        !current.some((candidate) => candidate.completion !== "partial" &&
          (candidate.createdAt || "") >= (artifact.createdAt || ""))) return artifact.generation.operationId;
    return;
  }
  return item ? item.resumeOperationId : artifact.resumable ? artifact.generation?.operationId : undefined;
}

// Store only the opaque operation identifier. Model responses and learning data
// remain in account-bound Drive records; every resumed server call reauthorizes.
function storedGenerations(key: string, storage: StorageLike): string[] {
  try {
    const value = storage.getItem(key);
    if (!value) return [];
    if (operationIdPattern.test(value)) return [value];
    const ids: unknown = JSON.parse(value);
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string" && operationIdPattern.test(id)) : [];
  } catch { return []; }
}

function saveGenerations(key: string, ids: string[], storage: StorageLike) {
  try {
    if (ids.length) storage.setItem(key, ids.length === 1 ? ids[0] : JSON.stringify(ids));
    else storage.removeItem(key);
  } catch { /* Browser storage can be disabled. Drive checkpoints still exist. */ }
}

export function rememberedGeneration(key: string, persistent: StorageLike, tab: StorageLike): string | null {
  const saved = storedGenerations(key, persistent);
  if (saved.length) return saved[0];
  const fallback = storedGenerations(key, tab);
  if (fallback.length) saveGenerations(key, fallback, persistent);
  return fallback[0] || null;
}

export function rememberGeneration(key: string, id: string, persistent: StorageLike, tab: StorageLike) {
  if (!operationIdPattern.test(id)) throw Error("Invalid generation identifier");
  const saved = storedGenerations(key, persistent);
  const ids = [...new Set([id, ...(saved.length ? saved : storedGenerations(key, tab))])];
  saveGenerations(key, ids, persistent);
  saveGenerations(key, ids, tab);
}

export function forgetGeneration(key: string, persistent: StorageLike, tab: StorageLike, id?: string, supersedesEarlier = false) {
  for (const storage of [persistent, tab]) {
    const saved = storedGenerations(key, storage);
    const index = id ? saved.indexOf(id) : -1;
    const remaining = !id ? [] : supersedesEarlier && index >= 0 ? saved.slice(0, index) : saved.filter((item) => item !== id);
    saveGenerations(key, remaining, storage);
  }
}

// A foreground reader can continue with its learning panel closed. Hidden/offline
// pages do not initiate another expensive request. The current request may finish
// server-side; the ordinary checkpoint replay reconciles it on return.
export async function waitForReader(signal: AbortSignal, onPause: () => void): Promise<void> {
  if (signal.aborted) throw signal.reason;
  if (document.visibilityState !== "hidden" && navigator.onLine) return;
  onPause();
  await new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("online", check);
      signal.removeEventListener("abort", abort);
    };
    const check = () => {
      if (document.visibilityState !== "hidden" && navigator.onLine) { cleanup(); resolve(); }
    };
    const abort = () => { cleanup(); reject(signal.reason); };
    document.addEventListener("visibilitychange", check);
    window.addEventListener("online", check);
    signal.addEventListener("abort", abort, { once: true });
    check();
    if (signal.aborted) abort();
  });
}

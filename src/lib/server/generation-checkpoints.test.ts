import { afterEach, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { checkpointEvidence, checkpointInference, GenerationContinuation, peekFirstInference, withGenerationCheckpoints,
  checkpointProviderUnavailable, markCheckpointProviderUnavailable, type CheckpointStore, type CheckpointValue } from "./generation-checkpoints";
import { AppError } from "./errors";

function memoryStore(): CheckpointStore {
  const values = new Map<string, CheckpointValue>();
  return { read: async (key) => values.get(key) || null,
    write: async (key, value) => { values.set(key, structuredClone(value)); } };
}
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.useRealTimers(); });

it("peeks exact standalone draft ownership without writing, generating, or replaying rejected legacy rounds", async () => {
  const store = memoryStore(), identity = { model: "primary", prompt: "unchanged original source" };
  const write = vi.spyOn(store, "write"), generate = vi.fn(async () => ({ content: "original draft", model: "primary" }));
  expect(await peekFirstInference(store, identity)).toEqual({ value: null, hasHistory: false });
  expect(write).not.toHaveBeenCalled();
  await withGenerationCheckpoints(store, () => checkpointInference(identity, generate));
  write.mockClear();
  expect(await peekFirstInference(store, identity)).toEqual({ value: { content: "original draft", model: "primary" }, hasHistory: true });
  expect(await peekFirstInference(store, { ...identity, prompt: "changed" })).toEqual({ value: null, hasHistory: false });
  expect(write).not.toHaveBeenCalled(); expect(generate).toHaveBeenCalledTimes(1);
  const legacy = memoryStore(), hash = createHash("sha256").update(JSON.stringify(identity)).digest("hex");
  await legacy.write(`round-0-inference-${hash}`, { content: "rejected legacy" });
  await legacy.write("round-0-failed", { content: "failed" });
  expect(await peekFirstInference(legacy, identity)).toEqual({ value: null, hasHistory: true });
});

it("keeps rejected drafts and review decisions recoverable while requiring a newly reviewed repair", async () => {
  const store = memoryStore();
  const calls: string[] = [];
  const call = (phase: string, content: string) => checkpointInference({ phase }, async () => {
    calls.push(phase); return { content, model: "test" };
  });
  const run = () => withGenerationCheckpoints(store, async () => {
    await call("draft", "bad draft");
    const review = await call("review", "rejected");
    if (review === "rejected") {
      const fixed = await call("repair with issue", "repaired draft");
      if (await call("review repair", "valid") === "valid") return fixed;
    }
    throw new Error("No accepted result");
  });
  for (let request = 0; request < 3; request++) await expect(run()).rejects.toBeInstanceOf(GenerationContinuation);
  expect(await run()).toBe("repaired draft");
  expect(calls).toEqual(["draft", "review", "repair with issue", "review repair"]);
});

it("isolates concurrent request contexts and binds cached responses to their full request identity", async () => {
  const alice = memoryStore(), bob = memoryStore();
  const generate = vi.fn(async () => ({ content: "A", model: "test" }));
  const outputs = await Promise.all([
    withGenerationCheckpoints(alice, () => checkpointInference({ prompt: "same" }, generate)),
    withGenerationCheckpoints(bob, () => checkpointInference({ prompt: "same" }, async () => ({ content: "B" }))),
  ]);
  expect(outputs).toEqual(["A", "B"]);
  expect(await withGenerationCheckpoints(alice, () => checkpointInference({ prompt: "same" }, generate))).toBe("A");
  await withGenerationCheckpoints(alice, () => checkpointInference({ prompt: "changed" }, generate));
  expect(generate).toHaveBeenCalledTimes(2);
});

it("pins the external evidence snapshot and does not report progress when saving a draft fails", async () => {
  const store = memoryStore();
  const search = vi.fn().mockResolvedValueOnce([{ title: "first" }]).mockResolvedValueOnce([{ title: "later" }]);
  expect(await withGenerationCheckpoints(store, () => checkpointEvidence(search))).toEqual([{ title: "first" }]);
  expect(await withGenerationCheckpoints(store, () => checkpointEvidence(search))).toEqual([{ title: "first" }]);
  expect(search).toHaveBeenCalledTimes(1);
  await expect(withGenerationCheckpoints({ ...store, write: async () => { throw Error("Drive unavailable"); } },
    () => checkpointInference("draft", async () => ({ content: "unreviewed" })))).rejects.toThrow("Drive unavailable");
});

it("keeps a temporary provider failure across request contexts, including a clock-bucket boundary", async () => {
  vi.useFakeTimers(); vi.setSystemTime(new Date("2026-11-27T14:24:59Z"));
  const store = memoryStore();
  await withGenerationCheckpoints(store, () => markCheckpointProviderUnavailable("primary"));
  vi.setSystemTime(new Date("2026-11-27T14:25:01Z"));
  expect(await withGenerationCheckpoints(store, () => checkpointProviderUnavailable("primary"))).toBe(true);
  expect(await withGenerationCheckpoints(memoryStore(), () => checkpointProviderUnavailable("primary"))).toBe(false);
  vi.setSystemTime(new Date("2026-11-27T14:30:01Z"));
  expect(await withGenerationCheckpoints(store, () => checkpointProviderUnavailable("primary"))).toBe(false);
});

it("does not replay a permanently rejected response forever and bounds repeated failed rounds", async () => {
  const store = memoryStore();
  const generate = vi.fn(async () => ({ content: "invalid" }));
  const run = () => withGenerationCheckpoints(store, async () => {
    await checkpointInference("same request", generate);
    throw new AppError(502, "Rejected after bounded repairs", "RESTART_SECTION");
  });
  for (let round = 0; round < 3; round++) await expect(run()).rejects.toMatchObject({ code: "RESTART_SECTION" });
  expect(generate).toHaveBeenCalledTimes(3);
  await expect(run()).rejects.toMatchObject({ code: "GENERATION_REVIEW_REQUIRED" });
  expect(generate).toHaveBeenCalledTimes(3);
});

it("recovers changed requests or review policy without resetting rejected-policy limits or accepted siblings", async () => {
  const store = memoryStore();
  const accepted = vi.fn(async () => ({ content: "accepted sibling" }));
  const sibling = () => withGenerationCheckpoints(store, () => checkpointInference({ prompt: "unaffected section" }, accepted));
  expect(await sibling()).toBe("accepted sibling");
  const generate = vi.fn(async () => ({ content: "candidate" }));
  const run = (model: string, revision: string, reject = true) => withGenerationCheckpoints(store, async () => {
    const result = await checkpointInference({ prompt: "same source", model }, generate);
    if (reject) throw new AppError(422, "Material issue", "RESTART_SECTION");
    return result;
  }, revision);
  for (let round = 0; round < 3; round++) await expect(run("model-a", "review-1")).rejects.toMatchObject({ code: "RESTART_SECTION" });
  await expect(run("model-a", "review-1")).rejects.toMatchObject({ code: "GENERATION_REVIEW_REQUIRED" });
  expect(generate).toHaveBeenCalledTimes(3);

  expect(await run("model-b", "review-1", false)).toBe("candidate");
  expect(await run("model-a", "review-2", false)).toBe("candidate");
  expect(generate).toHaveBeenCalledTimes(5);
  expect(await run("model-a", "review-2", false)).toBe("candidate");
  await expect(run("model-a", "review-1")).rejects.toMatchObject({ code: "GENERATION_REVIEW_REQUIRED" });
  expect(generate).toHaveBeenCalledTimes(5);
  expect(await sibling()).toBe("accepted sibling");
  expect(accepted).toHaveBeenCalledTimes(1);
});

it("migrates exact legacy requests only from an unfailed round and never replays rejected responses", async () => {
  const identity = { prompt: "same source", model: "test" };
  const hash = createHash("sha256").update(JSON.stringify(identity)).digest("hex");
  const store = memoryStore();
  await store.write(`round-0-inference-${hash}`, { content: "rejected legacy draft" });
  await store.write("round-0-failed", { content: "validation-failed" });
  await store.write(`round-1-inference-${hash}`, { content: "unfinished legacy candidate" });
  const generate = vi.fn(async () => ({ content: "fresh" }));
  const run = () => withGenerationCheckpoints(store, () => checkpointInference(identity, generate));
  expect(await run()).toBe("unfinished legacy candidate");
  expect(generate).not.toHaveBeenCalled();
  // The migrated request is now independent of the old key; a different exact
  // request still needs inference, and failed-round content cannot migrate.
  await store.write(`round-1-inference-${hash}`, { content: "changed legacy bytes" });
  expect(await run()).toBe("unfinished legacy candidate");
  expect(await withGenerationCheckpoints(store, () => checkpointInference({ ...identity, model: "changed" }, generate))).toBe("fresh");
  const rejected = memoryStore();
  for (let round = 0; round < 3; round++) {
    await rejected.write(`round-${round}-inference-${hash}`, { content: "rejected legacy draft" });
    await rejected.write(`round-${round}-failed`, { content: "validation-failed" });
  }
  expect(await withGenerationCheckpoints(rejected, () => checkpointInference(identity, generate))).toBe("fresh");
  expect(generate).toHaveBeenCalledTimes(2);
});

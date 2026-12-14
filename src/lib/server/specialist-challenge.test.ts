import { afterEach, expect, it, vi } from "vitest";
import { challengeInterpretation, nextAction } from "./specialist-challenge";
import { MISTRAL_CHALLENGER, NEMOTRON_MODEL, nvidiaRequestIdentity } from "./nvidia";
import { withGenerationCheckpoints, type CheckpointValue } from "./generation-checkpoints";

const task = { decision: "A implies B", evidence: [{ id: "p2", text: "A implies B only under C." }],
  problem: "conflicting-interpretations" as const, priorRetrieval: false, priorChallenge: false, remainingCalls: 1 };
const response = JSON.stringify({ verdict: "challenge", reason: "Missing C", sources: ["p2"] });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

it("retrieves only a specified missing relationship once, never escalates an empty basis or enables production", async () => {
  const fetch = vi.fn(); vi.stubGlobal("fetch", fetch);
  const reserve = vi.fn();
  expect(nextAction(task)).toBe("withhold");
  expect(nextAction({ ...task, problem: "clear" })).toBe("primary");
  expect(nextAction({ ...task, remainingCalls: 0 }, true)).toBe("withhold");
  expect(nextAction({ ...task, priorChallenge: true }, true)).toBe("withhold");
  const missing = { ...task, missing: "applicability of C", evidence: [] };
  expect(await challengeInterpretation(missing, reserve)).toEqual({ action: "retrieve", query: missing.missing });
  expect(await challengeInterpretation({ ...missing, priorRetrieval: true }, reserve)).toEqual({ action: "withhold" });
  vi.stubEnv("NODE_ENV", "production");
  expect(await challengeInterpretation(task, reserve)).toEqual({ action: "withhold" });
  expect(reserve).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

it("binds model, effort, reserve and terminal SSE content to one reusable specialist checkpoint", async () => {
  vi.stubEnv("NVIDIA_API_KEY", "offline");
  vi.stubEnv("VERCEL", undefined); vi.stubEnv("APP_ORIGIN", "http://localhost:3000");
  vi.stubEnv("MARGIN_LOCAL_LONG_RUNNING", "1");
  const info = vi.spyOn(console, "info").mockImplementation(() => {});
  const fetch = vi.fn(async (_url, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    expect(body).toMatchObject({ model: MISTRAL_CHALLENGER, stream: true });
    expect(body).not.toHaveProperty("response_format");
    expect(body).not.toHaveProperty("stream_options");
    return new Response("data: " + JSON.stringify({ choices: [{ delta: { reasoning_content: "PRIVATE", content: response },
      finish_reason: "stop" }] }) + '\n\ndata: {"choices":[],"usage":{"prompt_tokens":31,"completion_tokens":50,"total_tokens":81}}\n\ndata: [DONE]\n\n');
  });
  vi.stubGlobal("fetch", fetch);
  const cache = new Map<string, CheckpointValue>();
  const reserve = vi.fn(async () => {});
  const run = (problem: "conflicting-interpretations" | "repair-failed") =>
    withGenerationCheckpoints({ read: async id => cache.get(id) ?? null, write: async (id, value) => { cache.set(id, value); } },
      () => challengeInterpretation({ ...task, problem }, reserve));
  expect(await run(task.problem)).toMatchObject({ action: "repair", sources: ["p2"] });
  await run(task.problem);
  await run("repair-failed");
  expect(reserve).toHaveBeenCalledTimes(2);
  expect(fetch.mock.calls.map(([, init]) => JSON.parse(String(init.body)).reasoning_effort)).toEqual(["high", "medium"]);
  expect(JSON.stringify(info.mock.calls)).not.toContain("PRIVATE");
  expect(info.mock.calls.find(([name]) => name === "ai_provider")?.[1]).toMatchObject({ usageReported: true, usage: { total: 81 } });
  expect(() => nvidiaRequestIdentity("x", 4000, "none", false, undefined, MISTRAL_CHALLENGER)).toThrow();
  expect(() => nvidiaRequestIdentity("x", 4000, "high", true, undefined, MISTRAL_CHALLENGER)).toThrow();
  expect(() => nvidiaRequestIdentity("x", 8193, "low", false, undefined, MISTRAL_CHALLENGER)).toThrow();
  expect(nvidiaRequestIdentity("x", 4096, "high", false, undefined, MISTRAL_CHALLENGER))
    .not.toEqual(nvidiaRequestIdentity("x", 4096, "high", false, undefined, NEMOTRON_MODEL));
});

it.each([["stop", "broken"], ["length", response], ["stop", response.replace("p2", "missing")]])(
  "withholds unparseable, exhausted and foreign evidence responses (%s)", async (finish_reason, content) => {
    vi.stubEnv("NVIDIA_API_KEY", "offline"); vi.stubEnv("MARGIN_LOCAL_LONG_RUNNING", "0");
    const fetch = vi.fn(async () => Response.json({ choices: [{ finish_reason, message: { content } }] }));
    vi.stubGlobal("fetch", fetch);
    expect(await challengeInterpretation(task, async () => {})).toEqual({ action: "withhold" });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

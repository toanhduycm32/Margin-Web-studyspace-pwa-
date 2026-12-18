import { afterEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { callNvidia, modelName, NEMOTRON_MODEL, nvidiaRequestIdentity } from "./nvidia";
import { checkpointInference, checkpointSnapshot, GENERATION_RECOVERY_REVISION, isReviewReplay, resumeReview,
  savedInCurrentRound, withGenerationCheckpoints } from "./generation-checkpoints";
import { withInferenceContext } from "./provider-dispatch";

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.useRealTimers(); vi.restoreAllMocks(); });

it("probes only exact active-round planner inputs without creating a receipt or advancing the work", async () => {
  const entries = new Map<string, { content: string }>();
  const store = { read: async (key: string) => entries.get(key) ?? null,
    write: async (key: string, value: { content: string }) => { entries.set(key, value); } };
  const first = { slot: 1 };
  const old = { stage: "planning", source: "control" };
  const initialize = () => checkpointInference(first, async () => ({ content: "read" }));
  await withGenerationCheckpoints(store, initialize);
  await withGenerationCheckpoints(store, async () => {
    await initialize();
    await checkpointInference(old, async () => ({ content: "raw" }));
  });
  await withGenerationCheckpoints(store, async () => {
    expect(await savedInCurrentRound(old)).toBeUndefined();
    await initialize();
    expect(await savedInCurrentRound(old)).toEqual({ content: "raw" });
    expect(await savedInCurrentRound({ ...old, source: "changed" })).toBeNull();
    expect(entries.size).toBe(2);
    expect(await checkpointInference({ stage: "solve" }, async () => ({ content: "new" }))).toBe("new");
  });
  await withGenerationCheckpoints(store, async () => {
    await initialize();
    expect(await savedInCurrentRound(old)).toBeNull();
  }, "other-policy");
  const prefix = [...entries.keys()][0].split("-inference-")[0];
  entries.set(prefix + "-failed", { content: "failed" });
  await withGenerationCheckpoints(store, async () => {
    await initialize();
    expect(await savedInCurrentRound(old)).toBeNull();
  });
});

it("cannot spend, migrate legacy work or advance a review-only scope without proof", async () => {
  const entries = new Map<string, { content: string }>();
  const store = { read: async (key: string) => entries.get(key) ?? null,
    write: vi.fn(async (key: string, value: { content: string }) => { entries.set(key, value); }) };
  const send = vi.fn(async () => ({ content: "new" }));
  const replay = <T>(work: () => Promise<T>) => withGenerationCheckpoints(store, work, undefined, true, true);
  const error = { code: "REVIEW_REPLAY_MISMATCH" };
  const hash = createHash("sha256").update(JSON.stringify("legacy")).digest("hex");
  entries.set("round-0-inference-" + hash, { content: "legacy" });
  await expect(replay(() => checkpointInference("legacy", send))).rejects.toMatchObject(error);
  await expect(replay(() => checkpointInference("different", send))).rejects.toMatchObject(error);
  await expect(replay(() => checkpointSnapshot("missing", send))).rejects.toMatchObject(error);
  await expect(replay(async () => "finished early")).rejects.toMatchObject(error);
  expect(send).not.toHaveBeenCalled();
  expect(store.write).not.toHaveBeenCalled();
  expect(isReviewReplay()).toBe(false);
  expect(() => resumeReview()).toThrow();
  await withGenerationCheckpoints(store, () => checkpointInference("first", async () => ({ content: "signed" })));
  await expect(replay(async () => {
    expect(await checkpointInference("first", send)).toBe("signed");
    expect(isReviewReplay()).toBe(true);
    resumeReview();
    expect(() => resumeReview()).toThrow();
    return checkpointInference("review", send);
  })).resolves.toBe("new");
  expect(send).toHaveBeenCalledOnce();
});

it("keeps the historical MiniMax wire unchanged by a stale deployment override", () => {
  vi.stubEnv("NVIDIA_MODEL", "mistralai/mistral-large-4-1t-a52b");
  expect(modelName()).toBe("minimaxai/minimax-m3.1-flash");
});
it("pins Nemotron JSON and supported reasoning controls in the effective wire", () => {
  const draft = nvidiaRequestIdentity("Nguồn tiếng Việt", 6000, "none", true, undefined, NEMOTRON_MODEL);
  const repair = nvidiaRequestIdentity("Nguồn tiếng Việt", 6000, "low", true, undefined, NEMOTRON_MODEL);
  expect(draft.request).toMatchObject({ model: NEMOTRON_MODEL, reasoning_effort: "none", temperature: 0.6,
    top_p: 0.95, response_format: { type: "json_object" } });
  expect(repair.request.reasoning_effort).toBe("low");
  expect(() => nvidiaRequestIdentity("Nguồn", 6000, "medium", true, undefined, NEMOTRON_MODEL)).toThrow("Unsupported");
  expect(nvidiaRequestIdentity("Nguồn", 6000, "low").request).not.toHaveProperty("response_format");
});
it("puts explicit reasoning effort in the effective request and checkpoint identity", () => {
  const low = nvidiaRequestIdentity("same source", 16384, "low");
  const high = nvidiaRequestIdentity("same source", 16384, "high");
  expect(low.request.reasoning_effort).toBe("low");
  expect(high.request.reasoning_effort).toBe("high");
  expect(JSON.stringify(low.request)).not.toBe(JSON.stringify(high.request));
});
describe("local long inference", () => {
  function configure() {
    vi.stubEnv("VERCEL", undefined); vi.stubEnv("MARGIN_LOCAL_LONG_RUNNING", "1");
    vi.stubEnv("APP_ORIGIN", "http://localhost:3000");
    vi.stubEnv("NVIDIA_API_KEY", "test-key-only");
    vi.stubEnv("NVIDIA_MODEL", "mistralai/mistral-large-4-1t-a52b");
  }
  const event = (delta: object, finish: string | null = null) => `data: ${JSON.stringify({ choices: [{ delta, finish_reason: finish }] })}\n\n`;

  it("accepts a completed answer after the old wall limit without exposing reasoning", async () => {
    configure(); vi.useFakeTimers();
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    vi.stubGlobal("fetch", vi.fn(async (_url, options: RequestInit) => {
      expect(JSON.parse(String(options.body)).stream).toBe(true);
      expect(JSON.parse(String(options.body)).max_tokens).toBe(8500);
      return new Response(new ReadableStream({ start(controller) {
        const send = (text: string) => controller.enqueue(new TextEncoder().encode(text));
        setTimeout(() => send(event({ reasoning_content: "PRIVATE_REASONING_SENTINEL" })), 100_000);
        setTimeout(() => send(event({ reasoning_content: "Still computing" })), 250_000);
        setTimeout(() => {
          const text = new TextEncoder().encode(event({ content: '{"digest":"Tủy răng"}' }, "stop") + "data: [DONE]\n\n");
          // The UTF-8 decoder and line parser must handle arbitrary transport cuts.
          for (let index = 0; index < text.length; index += 7) controller.enqueue(text.slice(index, index + 7));
          controller.close();
        }, 400_000);
      } }));
    }));
    const result = callNvidia("Source", 8500, "low", async () => {});
    await vi.advanceTimersByTimeAsync(400_001);
    expect(await result).toBe('{"digest":"Tủy răng"}');
    expect(JSON.stringify(info.mock.calls)).not.toContain("PRIVATE_REASONING_SENTINEL");
    expect(info.mock.calls.find(([name]) => name === "ai_provider")?.[1]).toMatchObject({ outcome: "completed", elapsedMs: 400_000 });
  });

  it.each([
    [event({ content: "Apparently finished" }, "stop"), "before a completed answer"],
    [event({ reasoning_content: "No final answer" }, "stop") + "data: [DONE]\n\n", "no final answer"],
  ])("does not checkpoint an incomplete stream %#", async (body, message) => {
    configure();
    vi.stubGlobal("fetch", vi.fn(async () => new Response(body)));
    const write = vi.fn();
    await expect(withGenerationCheckpoints({ read: async () => null, write },
      () => callNvidia("Source", 8500, "low", async () => {}))).rejects.toThrow(message);
    expect(write).not.toHaveBeenCalled();
  });

  it("classifies output exhaustion separately from a retryable gateway failure", async () => {
    configure();
    const fetch = vi.fn(async () => new Response(event({ content: '{"targets":[' }, "length") + "data: [DONE]\n\n"));
    vi.stubGlobal("fetch", fetch);
    const values = new Map<string, import("./generation-checkpoints").CheckpointValue>();
    const store = { read: async (key: string) => values.get(key) || null,
      write: async (key: string, value: import("./generation-checkpoints").CheckpointValue) => { values.set(key, value); } };
    for (let index = 0; index < 2; index++) await expect(withGenerationCheckpoints(store,
      () => callNvidia("Source", 8500, "medium", async () => {}))).rejects.toMatchObject({
      status: 422, code: "MODEL_OUTPUT_EXHAUSTED", partialContent: '{"targets":[',
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    [400, "PROVIDER_REJECTED"], [401, "PROVIDER_ACCESS"],
    [402, "PROVIDER_CREDITS"], [503, "PROVIDER_UPSTREAM"],
  ])("separates permanent provider rejection from transient HTTP %i", async (status, code) => {
    configure();
    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status })));
    await expect(callNvidia("Source", 8500, "low", async () => {})).rejects.toMatchObject({ code });
  });

  it("correlates quota and fetch for a provider receipt without publishing an answer", async () => {
    configure();
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const fetch = vi.fn(async () => new Response(null, { status: 202 }));
    vi.stubGlobal("fetch", fetch);
    const write = vi.fn();
    const operationId = "receipt-probe";
    await expect(withInferenceContext({ operationId, subject: "alice", account: "account-hash", accountLimit: 1, processLimit: 1 },
      () => withGenerationCheckpoints({ read: async () => null, write },
        () => callNvidia("Source", 8500, "low", async () => {})))).rejects.toMatchObject({ code: "PROVIDER_PENDING" });
    const quota = info.mock.calls.find(([name]) => name === "ai_quota")?.[1];
    expect(quota).toMatchObject({ operationId, reserved: true, attemptId: expect.any(String) });
    expect(info.mock.calls.find(([name]) => name === "ai_dispatch")?.[1])
      .toMatchObject({ operationId, attemptId: quota.attemptId, outcome: "started" });
    expect(info.mock.calls.find(([name]) => name === "ai_provider")?.[1])
      .toMatchObject({ operationId, attemptId: quota.attemptId, upstreamStatus: 202, outcome: "failed" });
    expect(write).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("releases queued HTTP work during throttling without dispatching it early", async () => {
    configure();
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    let finishFirst!: (response: Response) => void;
    const firstReply = new Promise<Response>((resolve) => { finishFirst = resolve; });
    const fetch = vi.fn().mockReturnValue(firstReply);
    vi.stubGlobal("fetch", fetch);
    const reserve = vi.fn(async () => {});
    const infer = (subject: string) => withInferenceContext({ subject, account: `${subject}-hash`, accountLimit: 1, processLimit: 1 },
      () => callNvidia("Source", 8500, "low", reserve));
    const throttled = expect(infer("alice")).rejects.toMatchObject({ code: "PROVIDER_THROTTLED", retryAfterMs: 360_000 });
    const waiting = expect(infer("bob")).rejects.toMatchObject({ code: "PROVIDER_COOLDOWN", retryAfterMs: 360_000 });
    await vi.advanceTimersByTimeAsync(0);
    expect(fetch).toHaveBeenCalledTimes(1);
    finishFirst(new Response(null, { status: 429, headers: { "Retry-After": "360" } }));
    await Promise.all([throttled, waiting]);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(reserve).toHaveBeenCalledTimes(1);
    expect(info.mock.calls.find(([name, event]) => name === "ai_dispatch" && event.account === "bob-hash")?.[1])
      .toMatchObject({ outcome: "deferred", retryAfterMs: 360_000 });
  });

  it("releases quota if a selected attempt is cancelled during reservation before fetch", async () => {
    configure();
    const controller = new AbortController();
    const release = vi.fn(async () => {});
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    await expect(callNvidia("Source", 8500, "low", async () => {
      controller.abort();
      return release;
    }, controller.signal)).rejects.toMatchObject({ status: 499 });
    expect(fetch).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledOnce();
  });

  it.each([
    event({ content: "Truncated" }, "length") + event({}, "stop"),
    event({ content: "Finished" }, "stop") + event({ content: "Unexpected suffix" }),
    event({ content: "Finished" }, "stop") + event({ reasoning_content: "Unexpected reasoning" }),
    event({ content: "Finished" }, "stop") + event({}, "length"),
  ])("rejects events that contradict a terminal stream choice %#", async (body) => {
    configure();
    vi.stubGlobal("fetch", vi.fn(async () => new Response(body + "data: [DONE]\n\n")));
    const write = vi.fn();
    await expect(withGenerationCheckpoints({ read: async () => null, write },
      () => callNvidia("Source", 8500, "low", async () => {}))).rejects.toThrow("after a terminal response");
    expect(write).not.toHaveBeenCalled();
  });

  it("accepts usage after a completed stream choice before DONE", async () => {
    configure();
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const usage = { prompt_tokens: 123, completion_tokens: 45, total_tokens: 168 };
    vi.stubGlobal("fetch", vi.fn(async () => new Response(event({ content: "Complete answer" }, "stop") +
      `data: ${JSON.stringify({ choices: [], usage })}\n\ndata: [DONE]\n\n`)));
    expect(await callNvidia("Source", 8500, "low", async () => {})).toBe("Complete answer");
    expect(info.mock.calls.find(([name]) => name === "ai_provider")?.[1]).toMatchObject({ outcome: "completed", usage: { input: 123, output: 45, total: 168 } });
  });

  it.each([undefined, null, "", "tool_calls"])("does not checkpoint a nonstream answer without exact stop (%s)", async (finish) => {
    configure(); vi.stubEnv("MARGIN_LOCAL_LONG_RUNNING", undefined);
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ choices: [{ finish_reason: finish, message: { content: "Plausible answer" } }] })));
    const write = vi.fn();
    await expect(withGenerationCheckpoints({ read: async () => null, write },
      () => callNvidia("Source", 8500, "low", async () => {}))).rejects.toThrow("did not complete");
    expect(write).not.toHaveBeenCalled();
  });

  it("stops an inactive stream and preserves explicit user cancellation", async () => {
    configure(); vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn(async (_url, options: RequestInit) => new Response(new ReadableStream({
      start(controller) { options.signal!.addEventListener("abort", () => controller.error(options.signal!.reason)); },
    }))));
    const idleResult = expect(callNvidia("Source", 8500, "low", async () => {})).rejects.toThrow("stopped sending progress");
    await vi.advanceTimersByTimeAsync(900_001); await idleResult;
    const user = new AbortController();
    const cancelled = expect(callNvidia("Source", 8500, "low", async () => {}, user.signal)).rejects.toMatchObject({ status: 499 });
    await vi.advanceTimersByTimeAsync(1); user.abort(); await cancelled;
  });

  it("binds a checkpoint to the full effective model request", async () => {
    vi.stubEnv("MARGIN_LOCAL_LONG_RUNNING", undefined);
    vi.stubEnv("NVIDIA_API_KEY", "test-key-only");
    const fetchMock = vi.fn(async () => Response.json({ choices: [{ finish_reason: "stop", message: { content: "accepted" } }] }));
    vi.stubGlobal("fetch", fetchMock);
    const write = vi.fn();
    await withGenerationCheckpoints({ read: async () => null, write }, () => callNvidia("Source", 1234, "low", async () => {}));
    const [endpoint, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const request = JSON.parse(String(init.body));
    const key = createHash("sha256").update(JSON.stringify({ endpoint, request })).digest("hex");
    expect(request).toHaveProperty("temperature"); expect(request.messages[0].role).toBe("system");
    const policy = createHash("sha256").update(JSON.stringify([GENERATION_RECOVERY_REVISION, key])).digest("hex");
    expect(write).toHaveBeenCalledWith(`policy-${policy}-round-0-inference-${key}`, expect.objectContaining({ content: "accepted" }));
  });
});

it.each(["network", "partial", "pending", "gateway"] as const)(
  "blocks automatic and resumed academic duplicate sends after %s until a signed result exists", async issue => {
    vi.stubEnv("NVIDIA_API_KEY", "local-fixture");
    vi.stubEnv("MARGIN_LOCAL_LONG_RUNNING", "0");
    const entries = new Map<string, { content: string }>();
    const store = { read: async (key: string) => entries.get(key) ?? null,
      write: async (key: string, v: { content: string }) => { entries.set(key, v); } };
    const fetch = vi.fn(async () => {
      if (issue === "network") throw new TypeError("lost");
      return new Response("{", { status: issue === "pending" ? 202 : issue === "gateway" ? 504 : 200 });
    });
    vi.stubGlobal("fetch", fetch);
    const reserve = vi.fn(async () => {});
    const run = () => withGenerationCheckpoints(store,
      () => callNvidia("book", 500, "high", reserve, undefined, undefined, true, undefined, NEMOTRON_MODEL),
      undefined, true);
    await expect(run()).rejects.toMatchObject({ status: 409, code: "PROVIDER_UNCONFIRMED" });
    await expect(run()).rejects.toMatchObject({ code: "PROVIDER_UNCONFIRMED" });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(reserve).toHaveBeenCalledTimes(1);
    const marker = [...entries.keys()].find(name => name.endsWith("-send-0"))!;
    await store.write(marker.slice(0, -7), { content: "reconciled" });
    await expect(run()).resolves.toEqual("reconciled");
    expect(fetch).toHaveBeenCalledTimes(1);
  });

it("allows another academic send on confirmed refusal and replays a committed result without charge", async () => {
  vi.stubEnv("NVIDIA_API_KEY", "local-fixture");
  vi.stubEnv("MARGIN_LOCAL_LONG_RUNNING", "0");
  const values = new Map<string, { content: string }>();
  const store = { read: async (key: string) => values.get(key) ?? null,
    write: async (key: string, v: { content: string }) => { values.set(key, v); } };
  const fetch = vi.fn().mockResolvedValueOnce(new Response("", { status: 403 }))
    .mockResolvedValueOnce(Response.json({ choices: [{ finish_reason: "stop", message: { content: "approved" } }] }));
  vi.stubGlobal("fetch", fetch);
  const run = () => withGenerationCheckpoints(store,
    () => callNvidia("book", 500, "high", async () => {}, undefined, undefined, true, undefined, NEMOTRON_MODEL),
    undefined, true);
  await expect(run()).rejects.toMatchObject({ code: "PROVIDER_ACCESS" });
  expect(await run()).toEqual("approved");
  expect(await run()).toEqual("approved");
  expect(fetch).toHaveBeenCalledTimes(2);
});

it.each(["A", "B"])("preserves the queued checkpoint across capacity release by another job (subject %s)", async subject => {
  vi.stubEnv("NVIDIA_API_KEY", "fixture");
  vi.stubEnv("MARGIN_LOCAL_LONG_RUNNING", "0");
  const first = new Map<string, { content: string }>();
  const second = new Map<string, { content: string }>();
  const sent: string[] = [], conflicts: string[] = [];
  const started = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  vi.stubGlobal("fetch", vi.fn(async (_url, init) => {
    const task = JSON.parse(init.body).messages[1].content;
    sent.push(task);
    if (task === "first") { started.resolve(); await resume.promise; }
    return Response.json({ choices: [{ finish_reason: "stop", message: { content: task } }] });
  }));
  const run = (task: string, owner: string, store: typeof first) => withInferenceContext({
    subject: owner, account: owner, accountLimit: 1, processLimit: 1, operationId: task,
  }, () => withGenerationCheckpoints({
    read: async key => store.get(key) ?? null,
    write: async (key, value) => {
      if (store.has(key)) conflicts.push(task);
      else store.set(key, value);
    },
  }, () => callNvidia(task, 500, "high", async () => {}, undefined, undefined, true, undefined, NEMOTRON_MODEL), undefined, true));
  const running = run("first", "A", first);
  await started.promise;
  const waiting = run("second", subject, second);
  await new Promise(resolve => setTimeout(resolve, 5));
  expect(sent).toEqual(["first"]);
  resume.resolve();
  const results = await Promise.allSettled([running, waiting]);
  expect(conflicts).toEqual([]);
  expect(results).toEqual([{ status: "fulfilled", value: "first" }, { status: "fulfilled", value: "second" }]);
  for (const saved of [first, second]) expect([...saved.keys()].filter(k => k.endsWith("-send-0"))).toHaveLength(1);
  expect(await run("second", subject, second)).toBe("second");
  expect(sent).toEqual(["first", "second"]);
});

import { afterEach, describe, expect, it, vi } from "vitest";
import { aiAccountConcurrency, withAiAdmission } from "./ai-admission";
import { dispatchProvider } from "./provider-dispatch";

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

function mockDriveUsage() {
  const usage = new Map<string, number>();
  const calls: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string | URL, options?: RequestInit) => {
    const token = new Headers(options?.headers).get("Authorization")?.replace("Bearer ", "") || "";
    calls.push(token);
    if (String(url).includes("/upload/drive/v3/files?")) {
      usage.set(token, (usage.get(token) || 0) + 1);
      return Response.json({ id: "usage-record" });
    }
    if (String(url).includes("/drive/v3/files?")) return Response.json({
      files: Array.from({ length: usage.get(token) || 0 }, (_, index) => ({ id: `usage${index}` })),
    });
    throw new Error(`Unexpected URL: ${url}`);
  }));
  return { usage, calls };
}

describe("shared NVIDIA admission", () => {
  it("starts with five account slots for the integrated candidate", () => {
    expect(aiAccountConcurrency()).toBe(5);
  });
  it("can allow five configured slots for one user and a second user while bounding the account pool", async () => {
    vi.stubEnv("AI_ACCOUNT_CONCURRENCY", "5");
    vi.stubEnv("AI_PROCESS_CONCURRENCY", "6");
    const { usage, calls } = mockDriveUsage();
    const releaseAlice: Array<() => void> = [];
    let releaseBob!: () => void;
    let bobStarted!: () => void;
    const bobReady = new Promise<void>((resolve) => { bobStarted = resolve; });
    const alice = Array.from({ length: 5 }, (_, index) => withAiAdmission(
      { sub: "sub-alice-concurrent", accessToken: "token-alice" }, async (reserve) => {
        await reserve();
        return dispatchProvider(() => new Promise<string>((resolve) => { releaseAlice[index] = () => resolve(`A${index}`); }));
      }));
    const bob = withAiAdmission({ sub: "sub-bob-concurrent", accessToken: "token-bob" }, async (reserve) => {
      await reserve();
      return dispatchProvider(() => new Promise<string>((resolve) => { bobStarted(); releaseBob = () => resolve("B"); }));
    });
    await bobReady;
    while (releaseAlice.length < 5) await new Promise((resolve) => setTimeout(resolve, 0));
    const queued = vi.fn(async () => "again");
    const extra = withAiAdmission({ sub: "sub-alice-concurrent", accessToken: "token-alice" },
      () => dispatchProvider(queued));
    expect(queued).not.toHaveBeenCalled();
    expect(usage.get("token-alice")).toBe(5);
    expect(usage.get("token-bob")).toBe(1);
    expect(new Set(calls)).toEqual(new Set(["token-alice", "token-bob"]));
    releaseAlice.forEach((release) => release()); releaseBob();
    expect(await Promise.all([...alice, bob])).toEqual(["A0", "A1", "A2", "A3", "A4", "B"]);
    expect(await extra).toBe("again");
  });

  it("enforces a separate daily Drive quota for each account", async () => {
    vi.stubEnv("AI_DAILY_CALL_LIMIT", "2");
    const { usage } = mockDriveUsage();
    const alice = { sub: "sub-alice-daily", accessToken: "token-alice" };
    const bob = { sub: "sub-bob-daily", accessToken: "token-bob" };
    await withAiAdmission(alice, async (reserve) => { await reserve(); return "first"; });
    await withAiAdmission(alice, async (reserve) => { await reserve(); return "second"; });
    await expect(withAiAdmission(alice, async (reserve) => { await reserve(); return "third"; }))
      .rejects.toMatchObject({ status: 429 });
    expect(await withAiAdmission(bob, async (reserve) => { await reserve(); return "Bob's call"; })).toBe("Bob's call");
    expect(usage.get("token-alice")).toBe(2);
    expect(usage.get("token-bob")).toBe(1);
  });

  it("does not overspend in one process when Drive indexing lags", async () => {
    vi.stubEnv("AI_DAILY_CALL_LIMIT", "1");
    let uploads = 0;
    vi.stubGlobal("fetch", vi.fn(async (url: string | URL) => {
      if (String(url).includes("/upload/drive/v3/files?")) { uploads++; return Response.json({ id: "usage-record" }); }
      return Response.json({ files: [] });
    }));
    const user = { sub: "sub-lagging-index", accessToken: "token-lagging-index" };
    await withAiAdmission(user, async (reserve) => { await reserve(); return "ok"; });
    await expect(withAiAdmission(user, async (reserve) => { await reserve(); return "another"; }))
      .rejects.toMatchObject({ status: 429 });
    expect(uploads).toBe(1);
  });

  it("lets preparation overlap with actual inference and cancels queued work", async () => {
    vi.stubEnv("AI_PROCESS_CONCURRENCY", "1");
    let release!: () => void;
    let entered!: () => void;
    const started = new Promise<void>((resolve) => { entered = resolve; });
    const active = withAiAdmission({ sub: "saturated-alice", accessToken: "alice" },
      () => dispatchProvider(() => new Promise<string>((resolve) => { entered(); release = () => resolve("done"); })));
    await started;
    const controller = new AbortController();
    const remote = vi.fn(async () => "bob");
    const waiting = withAiAdmission({ sub: "saturated-bob", accessToken: "bob" },
      () => dispatchProvider(remote, controller.signal));
    expect(await withAiAdmission({ sub: "saturated-bob", accessToken: "bob" }, async () => "prepared")).toBe("prepared");
    controller.abort();
    await expect(waiting).rejects.toMatchObject({ status: 499 });
    expect(remote).not.toHaveBeenCalled();
    release(); expect(await active).toBe("done");
    expect(await withAiAdmission({ sub: "saturated-bob", accessToken: "bob" }, () => dispatchProvider(remote))).toBe("bob");
  });
});

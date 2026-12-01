import { afterEach, describe, expect, it, vi } from "vitest";
import { aiExecutionPolicy, aiRouteSignal } from "./execution-policy";

afterEach(() => vi.unstubAllEnvs());

describe("AI execution environment", () => {
  it("keeps hosted limits even when a local flag is copied into Vercel", () => {
    vi.stubEnv("VERCEL", "1"); vi.stubEnv("MARGIN_LOCAL_LONG_RUNNING", "1");
    expect(aiExecutionPolicy()).toMatchObject({ localLongRunning: false, stream: false,
      providerTimeoutMs: 260_000, routeTimeoutMs: 280_000 });
  });
  it("allows active local work beyond the hosted wall time while retaining cancellation", () => {
    vi.stubEnv("VERCEL", undefined); vi.stubEnv("MARGIN_LOCAL_LONG_RUNNING", "1");
    vi.stubEnv("APP_ORIGIN", "http://localhost:3000");
    vi.stubEnv("NODE_ENV", "production");
    expect(aiExecutionPolicy()).toMatchObject({ localLongRunning: true, stream: true,
      providerTimeoutMs: undefined, routeTimeoutMs: undefined, idleTimeoutMs: 900_000 });
    const request = new AbortController(), signal = aiRouteSignal(request.signal);
    request.abort(new Error("User stopped"));
    expect(signal.aborted).toBe(true);
    expect(signal.reason.message).toBe("User stopped");
  });
  it("does not treat a public origin as local even outside Vercel", () => {
    vi.stubEnv("VERCEL", undefined); vi.stubEnv("MARGIN_LOCAL_LONG_RUNNING", "1");
    vi.stubEnv("APP_ORIGIN", "https://margin.example");
    expect(aiExecutionPolicy().providerTimeoutMs).toBe(260_000);
  });
  it("permits a bounded local inactivity override without changing hosted policy", () => {
    vi.stubEnv("VERCEL", undefined); vi.stubEnv("MARGIN_LOCAL_LONG_RUNNING", "1");
    vi.stubEnv("APP_ORIGIN", "http://localhost:3000"); vi.stubEnv("MARGIN_LOCAL_AI_IDLE_MS", "1200000");
    expect(aiExecutionPolicy().idleTimeoutMs).toBe(1_200_000);
    vi.stubEnv("VERCEL", "1");
    expect(aiExecutionPolicy().idleTimeoutMs).toBe(300_000);
  });
});

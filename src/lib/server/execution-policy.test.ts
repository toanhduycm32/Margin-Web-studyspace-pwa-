import { afterEach, expect, it, vi } from "vitest";
import { aiExecutionPolicy } from "./execution-policy";

afterEach(() => vi.unstubAllEnvs());

it("preserves the deployed wire mode without deriving a deadline from the flag", () => {
  vi.stubEnv("VERCEL", "1");
  vi.stubEnv("MARGIN_LOCAL_LONG_RUNNING", "1");
  vi.stubEnv("APP_ORIGIN", "http://localhost:3000");
  expect(aiExecutionPolicy()).toEqual({ localLongRunning: false, stream: false });
});

it("enables the existing loopback stream mode without an inactivity clock", () => {
  vi.stubEnv("VERCEL", undefined);
  vi.stubEnv("MARGIN_LOCAL_LONG_RUNNING", "1");
  vi.stubEnv("APP_ORIGIN", "http://localhost:3000");
  vi.stubEnv("MARGIN_LOCAL_AI_IDLE_MS", "900000");
  expect(aiExecutionPolicy()).toEqual({ localLongRunning: true, stream: true });
  vi.stubEnv("APP_ORIGIN", "https://margin.example");
  expect(aiExecutionPolicy()).toEqual({ localLongRunning: false, stream: false });
});

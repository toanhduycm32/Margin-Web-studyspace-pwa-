import { afterEach, expect, it, vi } from "vitest";
import { ApiError } from "./api";
import { learningRequest } from "./learning-request";
import { ProviderBackpressure } from "./provider-backpressure";

afterEach(() => vi.useRealTimers());
const ready = async () => {};
const deferred = new ApiError(429, "waiting", "PROVIDER_COOLDOWN", 1000);

it("does not exhaust the send allowance when other workers trigger shared cooldowns", async () => {
  vi.useFakeTimers();
  const pressure = new ProviderBackpressure(5);
  let calls = 0;
  const send = async () => {
    if (++calls <= 5) throw deferred;
    if (calls === 6) throw new ApiError(429, "busy", "PROVIDER_THROTTLED", 30_000);
    return "saved";
  };
  const result = learningRequest(pressure, new AbortController().signal, ready, send, vi.fn());
  await vi.advanceTimersByTimeAsync(12_000);
  expect(calls).toBe(6);
  expect(pressure.workerLimit).toBe(4);
  await vi.runAllTimersAsync();
  expect(await result).toBe("saved");
  expect(calls).toBe(7);
});

it.each([
  [deferred, 13],
  [new ApiError(429, "limited", "PROVIDER_THROTTLED"), 5],
  [new ApiError(429, "quota", "DAILY_AI_LIMIT"), 1],
  [new ApiError(504, "timeout", "PROVIDER_TIMEOUT"), 2],
] as const)("bounds repeated errors separately for %s", async (error, count) => {
  vi.useFakeTimers();
  const send = vi.fn().mockRejectedValue(error);
  const check = expect(learningRequest(new ProviderBackpressure(5), new AbortController().signal,
    ready, send, vi.fn())).rejects.toBe(error);
  await vi.runAllTimersAsync();
  await check;
  expect(send).toHaveBeenCalledTimes(count);
});

it("cancels a deferred request without sending it again", async () => {
  vi.useFakeTimers();
  const controller = new AbortController();
  const send = vi.fn().mockRejectedValue(deferred);
  const check = expect(learningRequest(new ProviderBackpressure(5), controller.signal,
    ready, send, vi.fn())).rejects.toThrow("Đã dừng");
  await vi.advanceTimersByTimeAsync(10);
  controller.abort();
  await check;
  expect(send).toHaveBeenCalledTimes(1);
});

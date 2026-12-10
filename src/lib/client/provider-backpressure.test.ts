import { afterEach, expect, it, vi } from "vitest";
import { ProviderBackpressure } from "./provider-backpressure";

afterEach(() => vi.useRealTimers());

it("resets the delay after recovery without prematurely restoring worker capacity", () => {
  const pressure = new ProviderBackpressure(5);
  pressure.throttle(1000, 0);
  pressure.success(15_000); // a previous in-flight result during cooldown
  pressure.throttle(1000, 20_000);
  expect(pressure.readyAt).toBe(60_000);
  pressure.throttle(1000, 60_000);
  expect(pressure.readyAt).toBe(140_000);
  pressure.success(140_001);
  expect(pressure.workerLimit).toBe(2);
  pressure.throttle(1000, 141_000);
  expect(pressure.readyAt).toBe(161_000);
  expect(pressure.workerLimit).toBe(1);
  pressure.throttle(180_000, 161_000);
  expect(pressure.readyAt).toBe(341_000);
});

it("releases waiting requests gradually after provider throttling and restores capacity", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
  const pressure = new ProviderBackpressure(5);
  pressure.throttle(1000, 0);
  expect(pressure.limit).toBe(4);
  const signal = new AbortController().signal;
  let secondReady = false;
  const first = pressure.wait(signal);
  const second = pressure.wait(signal).then(() => { secondReady = true; });
  await vi.advanceTimersByTimeAsync(20_000);
  await first;
  expect(secondReady).toBe(false);
  await vi.advanceTimersByTimeAsync(2000);
  await second;
  for (let i = 0; i < 6; i++) pressure.success();
  expect(pressure.limit).toBe(5);
});

it("retains a cooldown longer than five minutes until the stated expiry", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
  const pressure = new ProviderBackpressure(5);
  pressure.pause(360_000);
  const ready = vi.fn();
  const pending = pressure.wait(new AbortController().signal, false).then(ready);
  expect(pressure.readyAt).toBe(360_000);
  await vi.advanceTimersByTimeAsync(359_999);
  expect(ready).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  await pending;
  expect(ready).toHaveBeenCalledTimes(1);
});

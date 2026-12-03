import { describe, expect, it } from "vitest";
import { completedPrefix, runWorkPool } from "./work-pool";

describe("bounded learning work pool", () => {
  it("fills an available slot and assembles out-of-order results by source", async () => {
    const release: Array<() => void> = [];
    const started: number[] = [];
    const promise = runWorkPool(4, 2, async (index) => {
      started.push(index);
      await new Promise<void>((resolve) => { release[index] = resolve; });
      return `part-${index}`;
    }, () => {});
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(started).toEqual([0, 1]);
    release[1]();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(started).toEqual([0, 1, 2]);
    release[2]();
    await new Promise((resolve) => setTimeout(resolve, 0));
    release[0]();
    await new Promise((resolve) => setTimeout(resolve, 0));
    release[3]();
    const outcome = await promise;
    expect(outcome.results).toEqual(["part-0", "part-1", "part-2", "part-3"]);
    expect(outcome.completed).toBe(4);
  });

  it("retains a contiguous prefix after a failed earlier segment", async () => {
    const outcome = await runWorkPool(4, 2, async (index) => {
      if (index === 1) throw new Error("provider failed");
      return index;
    }, () => {});
    expect(outcome.error).toBeInstanceOf(Error);
    expect(completedPrefix(outcome.results)).toEqual([0]);
  });

  it("dispatches semantic units across sections while preserving source positions", async () => {
    const started: number[] = [];
    const outcome = await runWorkPool(4, 2, async (index) => {
      started.push(index);
      return `source-${index}`;
    }, () => {}, undefined, [0, 3, 1, 2]);
    expect(started.slice(0, 2)).toEqual([0, 3]);
    expect(outcome.results).toEqual(["source-0", "source-1", "source-2", "source-3"]);
  });

  it("reduces new work after provider throttling while preserving completed work", async () => {
    let capacity = 3;
    const active: number[] = [];
    const release: Array<() => void> = [];
    const started: number[] = [];
    const promise = runWorkPool(5, () => capacity, async (index) => {
      started.push(index); active.push(index);
      await new Promise<void>((resolve) => { release[index] = resolve; });
      active.splice(active.indexOf(index), 1);
      return index;
    }, () => {});
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(started).toEqual([0, 1, 2]);
    capacity = 1;
    release[0]();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(started).toEqual([0, 1, 2]);
    release[1](); release[2]();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(started).toEqual([0, 1, 2, 3]);
    release[3]();
    await new Promise((resolve) => setTimeout(resolve, 0));
    release[4]();
    expect((await promise).results).toEqual([0, 1, 2, 3, 4]);
  });
});

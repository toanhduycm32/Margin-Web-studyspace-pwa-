import { describe, expect, it } from "vitest";
import { completedPrefix, runDependentWorkPool, runWorkPool } from "./work-pool";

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

describe("dependency-aware learning work", () => {
  it("keeps preparing later groups while earlier question authors are ready", async () => {
    const started: number[] = [], release: Array<() => void> = [];
    const jobs = [
      { dependencies: [], priority: 1, preparesSource: true }, { dependencies: [], priority: 1, preparesSource: true },
      { dependencies: [], priority: 1, preparesSource: true }, { dependencies: [], priority: 1, preparesSource: true },
      { dependencies: [0], priority: 0 }, { dependencies: [0], priority: 0 },
    ];
    const run = runDependentWorkPool(jobs, 2, async (index) => {
      started.push(index);
      await new Promise<void>((resolve) => { release[index] = resolve; });
    }, () => {});
    const turn = () => new Promise((resolve) => setTimeout(resolve, 0));
    expect(started).toEqual([0, 1]);
    release[0](); await turn();
    expect(started).toEqual([0, 1, 4]);
    release[1](); await turn();
    expect(started).toEqual([0, 1, 4, 2]);
    release[2](); await turn(); release[3](); await turn();
    release[4](); release[5]();
    expect((await run).completed).toBe(6);
  });

  it("uses a freed slot for a ready question rather than waiting for an unrelated semantic map", async () => {
    const started: number[] = [], release: Array<() => void> = [];
    const jobs = [
      { dependencies: [], priority: 1 }, { dependencies: [], priority: 1 },
      { dependencies: [0], priority: 0 }, { dependencies: [1], priority: 0 },
    ];
    const operation = runDependentWorkPool(jobs, 2, async (index) => {
      started.push(index);
      await new Promise<void>((resolve) => { release[index] = resolve; });
      return index;
    }, () => {});
    expect(started).toEqual([0, 1]);
    release[0]();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(started).toEqual([0, 1, 2]);
    release[2](); release[1]();
    await new Promise((resolve) => setTimeout(resolve, 0));
    release[3]();
    expect((await operation).results).toEqual([0, 1, 2, 3]);
  });

  it("does not start a dependent question when semantic preparation fails", async () => {
    const started: number[] = [];
    const result = await runDependentWorkPool([{ dependencies: [] }, { dependencies: [0] }], 2,
      async (index) => { started.push(index); throw new Error("semantic failed"); }, () => {});
    expect(started).toEqual([0]);
    expect(result.error).toBeInstanceOf(Error);
    expect(result.completed).toBe(0);
  });

  it("keeps working on independent sections when one section needs explicit recovery", async () => {
    const needsRecovery = new Error("section needs recovery");
    const started: number[] = [];
    const jobs = [{ dependencies: [] }, { dependencies: [0] }, { dependencies: [] }, { dependencies: [2] }];
    const result = await runDependentWorkPool(jobs, 2, async (index) => {
      started.push(index);
      if (index === 0) throw needsRecovery;
      return index;
    }, () => {}, undefined, (error) => error === needsRecovery);
    expect(started).toEqual([0, 2, 3]);
    expect(result).toEqual({ results: [undefined, undefined, 2, 3], completed: 2, error: needsRecovery });
  });
});

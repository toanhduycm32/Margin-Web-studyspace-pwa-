import { expect, it } from "vitest";
import { academicSlots } from "./academic-slots.mjs";

it("accounts for unobserved work and merges only matching evidence, answers and learner decisions", () => {
  const budget = { academic: {}, limits: [6, 1], total: 7, ranges: [{ sectionIndex: 0, startPage: 1, endPage: 2 },
    { sectionIndex: 1, startPage: 3, endPage: 3 }] };
  const item = { id: "a", objectiveId: "slot-1-1", question: "Which condition?", sourceExcerpt: "Test",
    options: ["one", "two"], correctOptionIds: [1], responseType: "single_best", startPage: 1, endPage: 1 };
  const shared = { documentId: "fixture", sourceMd5: "sample" };
  const artifact = { ...shared, generation: { operationId: "op" }, payload: { questions: [item] } };
  const map = { ...shared, operationId: "op", chunkIndex: 0, startPage: 1, endPage: 2,
    quizBlueprint: [1,2,3,4,5].map(n => ({ id: "slot-1-" + n, category: "theory" })),
    questions: [item, { ...item, id: "b", objectiveId: "slot-1-2", options: ["two", "one"], correctOptionIds: [0] },
      { ...item, id: "c", objectiveId: "slot-1-3", sourceExcerpt: "Different" },
      { ...item, id: "d", objectiveId: "slot-1-4", correctOptionIds: [0] }] };
  const result = academicSlots(budget, [{ map }], artifact);
  expect(result.counts).toEqual({ retained: 1, merged: 1, "removed-at-publication": 2, withheld: 1, pending: 1, unplanned: 1 });
  expect(result.slots[1].survivor).toBe("a");
  expect(result.unobservedHistories).toBe(7);
  expect(() => academicSlots(budget, [{ map: { ...map, operationId: "other" } }], artifact)).toThrow("Mismatched");
  expect(() => academicSlots(budget, [{ map }], { ...artifact, payload: { questions: [item, item] } })).toThrow("Duplicate");
});

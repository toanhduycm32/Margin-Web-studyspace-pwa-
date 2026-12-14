import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { ASSESSMENT_WORK_VERSION, BOUNDED_QUIZ_PROFILE, NEMOTRON_QUIZ_COVERAGE_PLAN } from "../shared/limits";
import { quizBudgetSourceIdentity } from "../shared/quiz-budget";
import type { GenerationOperation, MapRecord } from "../shared/types";
import { boundedRangeLimit, checkBoundedMap, completeBoundedRanges, createBoundedQuiz } from "./bounded-quiz";

const first = "Page 1\nA mechanism is supported in the first section.";
const section = { id: "section-1", title: "Study chapter", startPage: 1, endPage: 2, source: "heading" as const };
const hash = (input: string) => createHash("sha256").update(quizBudgetSourceIdentity(input)).digest("hex");
const source = { pageCount: 2, book: false, sections: [section], ranges: [
  { startPage: 1, endPage: 1, sectionIndex: 0, sourceHash: hash(first),
    emptyPages: [], excluded: false, educationalSignals: ["r:observed-mechanism"], clinicalSignals: 0 },
  { startPage: 2, endPage: 2, sectionIndex: 0, sourceHash: hash("Page 2\n[No extractable text]"),
    emptyPages: [2], excluded: true, educationalSignals: [], clinicalSignals: 0 },
] };
const seed = { id: "ab10945d-0934-4979-b875-15fb93bb9cb8", documentId: "fixture-book", sourceMd5: "a".repeat(32) };
const sealed = createBoundedQuiz(seed, source);
const protocol = { requestedCount: 0, assessmentWorkVersion: ASSESSMENT_WORK_VERSION, evidenceMode: "research" as const };
const operation: GenerationOperation = { ...seed, ...sealed, schema: 1, subject: "fixture-subject", kind: "quiz",
  quizProfile: BOUNDED_QUIZ_PROFILE, executionPlan: NEMOTRON_QUIZ_COVERAGE_PLAN, startedAt: "2026-12-11T00:00:00Z" };
const request = { ...protocol, operationId: sealed.id, kind: "quiz" as const, documentId: seed.documentId,
  sourceMd5: seed.sourceMd5, chunkIndex: 0, chunkCount: 2, startPage: 1, endPage: 1,
  pageCount: 2, emptyPages: [], text: first, section, excluded: false };
const map: MapRecord = { ...request, schema: 3, subject: operation.subject,
  executionPlan: operation.executionPlan, textHash: hash(first), questions: [] };

it("binds a predictable operation to exact source, placement and budget", () => {
  expect(createBoundedQuiz(seed, source)).toEqual(sealed);
  expect(createBoundedQuiz(seed, { ...source, ranges: [
    { ...source.ranges[0], sourceHash: "1".repeat(64) }, source.ranges[1],
  ] }).id).not.toBe(sealed.id);
  expect(boundedRangeLimit(sealed.quizBudget, request)).toBe(1);
  const reordered = { source: section.source, title: section.title, id: section.id, endPage: 2, startPage: 1 };
  expect(boundedRangeLimit(sealed.quizBudget, { ...request, section: reordered })).toBe(1);
  expect(() => checkBoundedMap(sealed.quizBudget, { ...map, section: reordered })).not.toThrow();
  expect(() => boundedRangeLimit(sealed.quizBudget, { ...request, section: { ...reordered, title: "Different" } })).toThrow();
  expect(() => checkBoundedMap(sealed.quizBudget, { ...map, section: { ...reordered, title: "Different" } })).toThrow();
  expect(() => boundedRangeLimit(sealed.quizBudget, { ...request, text: first + " Extra." })).toThrow();
  expect(() => boundedRangeLimit(sealed.quizBudget, { ...request,
    boundaryContext: { after: { page: 2, text: "Different supporting content." } } })).toThrow();
  expect(() => boundedRangeLimit(sealed.quizBudget, { ...request, chunkIndex: 1, startPage: 2, endPage: 2 })).toThrow();
});

it("reconciles unselected ranges without maps and rejects duplicate selected work", () => {
  const result = completeBoundedRanges(sealed.quizBudget, [map], operation, protocol, false);
  expect(result.map(({ startPage, endPage, emptyPages }) => ({ startPage, endPage, emptyPages }))).toEqual([
    { startPage: 1, endPage: 1, emptyPages: [] }, { startPage: 2, endPage: 2, emptyPages: [2] },
  ]);
  expect(() => completeBoundedRanges(sealed.quizBudget, [map, map], operation, protocol, false)).toThrow();
  expect(() => completeBoundedRanges(sealed.quizBudget, [], operation, protocol, false)).toThrow();
  expect(() => checkBoundedMap(sealed.quizBudget, { ...map, quizBlueprint: [
    { id: "slot-1-2", ref: "t2", topic: "Fixture", k: "Actor and mechanism", q: "Compare the mechanism",
      e: "p1b1", s: [], category: "theory", demand: "understand", priority: "essential" },
  ] })).toThrow();
});

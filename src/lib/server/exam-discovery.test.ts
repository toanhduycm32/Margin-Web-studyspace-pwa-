import { expect, it } from "vitest";
import { comparisonExample, creditExamDesign, discoverExam, examNeed, searchExamIndex } from "./exam-discovery";
import type { QuizQuestionV2 } from "../shared/types";

// TESTING.md T04 · Discovery, source rights and separation from clinical evidence.
it("finds a released diagnostic locator from a private lesson without exposing the lesson or copying an item", () => {
  const text = "Bệnh lý tuỷ răng – tài liệu của tài khoản riêng số 12345";
  const cold = discoverExam(text)!;
  expect(cold.receipts.find(row => row.id.startsWith("ndeb"))).toMatchObject({
    disposition: "locator", url: expect.stringContaining("#page=14"),
  });
  expect(cold.receipts.find(row => row.id.startsWith("ndeb"))!.score)
    .toBeGreaterThan(cold.receipts.find(row => row.id.startsWith("jcnde"))!.score);
  expect(JSON.stringify(cold.need)).not.toContain("12345");
  expect(cold.selected?.rights).toContain("Design study only");
  expect(cold.instruction).toContain("dấu phân biệt");
  expect(cold.instruction).not.toMatch(/NDEB|Trạng thái L|12345/u);
  expect(discoverExam(text)?.reused).toBe(true);
  expect(discoverExam(text, "other-operation")?.reused).toBe(false);
  expect(discoverExam("Bài văn học")).toBeUndefined();
});

it("uses a solved original example only within its level, scope, format and current permission", () => {
  const need = examNeed("Thay đổi thể tích")!;
  const original = comparisonExample;
  const found = searchExamIndex(need, [original]);
  expect(found.receipts[0].disposition).toBe("adaptable");
  const item: QuizQuestionV2 = {
    question: "Thay đổi yếu tố nào làm sai điều kiện của phép đo?", options: ["A", "B", "C"],
    explanation: "Cần giữ nhiệt độ ổn định.", optionExplanations: ["Nhiệt độ thay đổi.", "Không đổi.", "Không đổi."],
    id: "test", responseType: "single_best", selectionCount: null, correctOptionIds: [0],
    sourceExcerpt: "Giữ nhiệt độ ổn định khi thay đổi thể tích.", startPage: 1, endPage: 1, questionFamily: "compare",
    cognitiveDemand: "analyze", difficulty: "advanced",
  };
  expect(creditExamDesign(item, found.selected!)?.assessmentMethodSources?.[0].url).toBe(original.url);
  expect(creditExamDesign({ ...item, question: original.example!.question }, original)).toBeUndefined();
  const revoked = searchExamIndex(need, [{ ...original, permission: "revoked" }]);
  expect(revoked.selected).toBeUndefined();
  expect(revoked.receipts[0].reason).toBe("permission revoked");
  expect(JSON.stringify(revoked)).not.toContain(original.example!.question);
  expect(searchExamIndex(need, [{ ...original, example: { ...original.example!, key: [2] } }]).selected).toBeUndefined();
  expect(searchExamIndex(need, [{ ...original, level: "licensure" }]).selected).toBeUndefined();
  expect(searchExamIndex(need, [{ ...original, population: "child" }]).selected).toBeUndefined();
  expect(searchExamIndex(need, [{ ...original, format: "select_all" }]).selected).toBeUndefined();
  expect(searchExamIndex(need, [{ ...original, url: "https://untrusted.invalid/" }]).receipts).toEqual([]);
  expect(searchExamIndex(need, []).outcome).toBe("no-match");
  expect(searchExamIndex(need, undefined).outcome).toBe("unavailable");
  expect(revoked.outcome).toBe("revoked");
  expect(creditExamDesign({ ...item, options: ["A", "B", "Mô hình Lam"] }, original)).toBeUndefined();
  expect(creditExamDesign({ ...item, sourceExcerpt: "Viêm tủy" }, original)?.assessmentMethodSources).toBeUndefined();
  expect(creditExamDesign(item, { ...original, version: "old" })).toBeUndefined();
});

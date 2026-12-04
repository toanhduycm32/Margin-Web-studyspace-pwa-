import { afterEach, expect, it, vi } from "vitest";
import { assessmentReasoningEffort, assessmentTaskReasoningEffort, semanticTaskReasoningEffort } from "./assessment-reasoning";

afterEach(() => vi.unstubAllEnvs());

it("keeps the measured working baseline as the default", () => {
  expect(assessmentReasoningEffort()).toBe("low");
});

it("allows a deliberate experiment without changing summary/model policy", () => {
  vi.stubEnv("MARGIN_ASSESSMENT_REASONING", "low");
  expect(assessmentReasoningEffort()).toBe("low");
  vi.stubEnv("MARGIN_ASSESSMENT_REASONING", "medium");
  expect(assessmentReasoningEffort()).toBe("medium");
  vi.stubEnv("MARGIN_ASSESSMENT_REASONING", "high");
  expect(assessmentReasoningEffort()).toBe("high");
  vi.stubEnv("MARGIN_ASSESSMENT_REASONING", "invalid");
  expect(() => assessmentReasoningEffort()).toThrow("Invalid assessment reasoning");
});

it("uses medium reasoning only for supported clinical assessment work", () => {
  vi.stubEnv("MARGIN_ASSESSMENT_REASONING", "low");
  const caseSource = [{ title: "Case", year: "2024", url: "https://example.org/case",
    abstract: "Public case", kind: "case_report" as const }];
  const clinical = "Người bệnh có triệu chứng đau. Chẩn đoán phân biệt dựa trên thử lạnh và gõ ngang.";
  expect(assessmentTaskReasoningEffort(clinical, caseSource)).toBe("medium");
  expect(assessmentTaskReasoningEffort("Giải phẫu men và ngà răng.", caseSource)).toBe("low");
  expect(assessmentTaskReasoningEffort(clinical, [])).toBe("low");
  vi.stubEnv("MARGIN_ASSESSMENT_REASONING", "high");
  expect(assessmentTaskReasoningEffort(clinical, caseSource)).toBe("high");
});

it("allocates preparation reasoning by complexity rather than only length", () => {
  expect(semanticTaskReasoningEffort("x".repeat(12_000))).toBe("low");
  expect(semanticTaskReasoningEffort("Nếu có điều kiện. Tuy nhiên phải phân biệt. Đồng thời xét ngoại lệ.")).toBe("medium");
});

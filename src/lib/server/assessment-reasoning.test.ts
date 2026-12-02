import { afterEach, expect, it, vi } from "vitest";
import { assessmentReasoningEffort } from "./assessment-reasoning";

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

import { AppError } from "./errors";
import type { ReasoningEffort } from "./nvidia";
import { clinicalSignalCount, type EvidenceSource } from "./evidence";

// Matched local passages did not establish a quality gain from medium/high;
// high + research reached 252 s against the hosted 260 s provider deadline.
// Keep the working low baseline and permit a deliberate, reversible trial.
export function assessmentReasoningEffort(): ReasoningEffort {
  const configured = (process.env.MARGIN_ASSESSMENT_REASONING || "low").trim().toLowerCase();
  if (["low", "medium", "high"].includes(configured)) return configured as ReasoningEffort;
  throw new AppError(503, "Invalid assessment reasoning configuration.");
}

export function assessmentTaskReasoningEffort(source: string, evidence: EvidenceSource[]): ReasoningEffort {
  const configured = assessmentReasoningEffort();
  if (configured !== "low") return configured;
  // Spend more reasoning only where a source passage and a real research or
  // assessment example together support a clinical decision task.
  return clinicalSignalCount(source) >= 2 && evidence.some((item) =>
    item.kind === "case_report" || item.kind === "assessment_pattern") ? "medium" : "low";
}

// Full-book trials found that medium reasoning on dense semantic groups can
// exceed a hosted request deadline. Keep medium for compact source passages;
// larger passages still receive a model-written map with low reasoning.
export function semanticTaskReasoningEffort(source: string): ReasoningEffort {
  return source.length <= 7_000 ? "medium" : "low";
}

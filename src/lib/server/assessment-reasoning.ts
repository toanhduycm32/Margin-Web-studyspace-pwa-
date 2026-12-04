import { AppError } from "./errors";
import type { ReasoningEffort } from "./nvidia";
import { clinicalSignalCount, type EvidenceSource } from "./evidence";
import type { AssessmentTask } from "./assessment-work";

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

// The local path has no hosted wall deadline. Semantic interpretation has the
// highest reuse: several quiz parts consume one map. Source character count
// alone is not a measure of intellectual difficulty.
export function semanticTaskReasoningEffort(source: string): ReasoningEffort {
  const relationSignals = source.match(/(?<!\p{L})(?:nếu|ngoại lệ|tuy nhiên|phân biệt|đồng thời|chỉ khi)(?!\p{L})/giu)?.length || 0;
  return relationSignals >= 5 || clinicalSignalCount(source) >= 3 ? "medium" : "low";
}

export function assessmentWorkEffort(task: AssessmentTask, evidence: EvidenceSource[]): ReasoningEffort {
  const configured = assessmentReasoningEffort();
  if (process.env.MARGIN_ASSESSMENT_REASONING?.trim()) return configured;
  const multiPage = task.understanding.targets.some((target) =>
    (target.intent === "mechanism" || target.intent === "clinical" || (target.support?.length || 0) >= 2) &&
    target.support?.some((span) => span.page !== target.page));
  const supportedComparison = task.mode === "clinical" && task.understanding.targets.some((target) =>
    target.intent === "clinical" && target.condition && target.support?.length) && evidence.some((reference) => reference.kind === "case_report");
  return multiPage || supportedComparison ? "medium" : "low";
}

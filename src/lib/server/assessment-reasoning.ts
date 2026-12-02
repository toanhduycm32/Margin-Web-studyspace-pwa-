import { AppError } from "./errors";
import type { ReasoningEffort } from "./nvidia";

// Matched local passages did not establish a quality gain from medium/high;
// high + research reached 252 s against the hosted 260 s provider deadline.
// Keep the working low baseline and permit a deliberate, reversible trial.
export function assessmentReasoningEffort(): ReasoningEffort {
  const configured = (process.env.MARGIN_ASSESSMENT_REASONING || "low").trim().toLowerCase();
  if (["low", "medium", "high"].includes(configured)) return configured as ReasoningEffort;
  throw new AppError(503, "Invalid assessment reasoning configuration.");
}

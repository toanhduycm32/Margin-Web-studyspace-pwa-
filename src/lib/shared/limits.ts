// Stay below the deployed function's 4.5 MB request/response envelope.
export const MAX_LEARNING_RECORD_BYTES = 3_500_000;
export const MAX_FINALIZE_BYTES = 4_000_000;
// Only the decoded, signed map envelope may exceed the wire limit.
export const MAX_DECODED_FINALIZE_BYTES = 8_000_000;
export const MAX_CHUNK_REQUEST_BYTES = 220_000;
export const MAX_QUESTION_BYTES = 10_000;
export const ASSESSMENT_WORK_VERSION = "understanding-v1";
export const QUIZ_PLAN_REVISION = "coherent-quiz-v1";
export const NEMOTRON_LEARNING_PLAN = "nemotron-source-v1";
export const NEMOTRON_PROFESSIONAL_PLAN = "nemotron-professional-v2";
export const NEMOTRON_COMPACT_PLAN = "nemotron-professional-v3";
export const NEMOTRON_QUIZ_QUALITY_PLAN = "nemotron-professional-v4";
export const NEMOTRON_QUIZ_REPAIR_PLAN = "nemotron-professional-v5";
export const QUIZ_REPAIR_CONTINUATION_STEPS = 5;
export const NEMOTRON_QUIZ_COVERAGE_PLAN = "nemotron-coverage-v6";
export const ADAPTIVE_QUIZ_PROFILE = "adaptive-work-v1";
export const BOUNDED_QUIZ_PROFILE = "bounded-assessment-v1";
export const MAX_BOUNDED_QUIZ_ITEMS = 300;
// Planning can use two requests, followed by authoring, three first-pass
// checks and three repair checks. Each HTTP exchange admits one fresh call.
export const QUIZ_COVERAGE_CONTINUATION_STEPS = 9;
export type NemotronLearningPlan =
  typeof NEMOTRON_LEARNING_PLAN | typeof NEMOTRON_PROFESSIONAL_PLAN | typeof NEMOTRON_COMPACT_PLAN |
  typeof NEMOTRON_QUIZ_QUALITY_PLAN | typeof NEMOTRON_QUIZ_REPAIR_PLAN | typeof NEMOTRON_QUIZ_COVERAGE_PLAN;

export function isNemotronLearningPlan(plan: unknown): plan is NemotronLearningPlan {
  return plan === NEMOTRON_LEARNING_PLAN || plan === NEMOTRON_PROFESSIONAL_PLAN || plan === NEMOTRON_COMPACT_PLAN ||
    plan === NEMOTRON_QUIZ_QUALITY_PLAN || plan === NEMOTRON_QUIZ_REPAIR_PLAN || plan === NEMOTRON_QUIZ_COVERAGE_PLAN;
}

export const SUMMARY_WORK_VERSION = "grounded-summary-v1";

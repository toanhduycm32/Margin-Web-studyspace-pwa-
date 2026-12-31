import { BOUNDED_QUIZ_PROFILE, NEMOTRON_COMPACT_PLAN, NEMOTRON_QUIZ_COVERAGE_PLAN } from "../shared/limits";
import type { AcademicProfile, GenerationOperation } from "../shared/types";
import { AppError } from "./errors";

export function sectionEnabled(resume = false) {
  const p = academicProfile("quiz");
  return (resume || process.env.MARGIN_SECTION_QUIZ === "1") && !process.env.VERCEL &&
    /^http:\/\/localhost(?::\d+)?\/?$/.test(process.env.APP_ORIGIN || "") &&
    p?.policy === 2 && !p.specialist;
}

export function academicProfile(kind: GenerationOperation["kind"]): AcademicProfile | undefined {
  if (process.env.MARGIN_ACADEMIC_PROFILE !== "1" || process.env.MARGIN_KNOWLEDGE !== "1") return;
  if (kind === "quiz" ? process.env.MARGIN_BOUNDED_QUIZ !== "1" : process.env.MARGIN_VERIFY_SUMMARY !== "1") return;
  const specialist = process.env.MARGIN_ACADEMIC_CHALLENGER;
  return { version: "academic-v1", policy: 2, ...(specialist === "mistral" || specialist === "minimax" ? { specialist } : {}) };
}

export function requireAcademicProfile(operation: GenerationOperation) {
  if (!operation.academicProfile && !operation.quizBudget?.academic) return;
  const current = academicProfile(operation.kind);
  if (!current || operation.academicProfile?.version !== current.version || operation.academicProfile.policy !== current.policy ||
      operation.academicProfile.specialist !== current.specialist || !operation.knowledge ||
      operation.sourceFormat !== "layout-v2" || operation.understandingFormat !== "source-spans-v1" ||
      !(operation.kind === "quiz" ? operation.quizProfile === BOUNDED_QUIZ_PROFILE &&
        operation.executionPlan === NEMOTRON_QUIZ_COVERAGE_PLAN && operation.quizBudget?.academic :
        operation.executionPlan === NEMOTRON_COMPACT_PLAN && operation.summaryVerification === 1)) {
    throw new AppError(409, "Cấu hình học thuật của lượt này đã thay đổi. Các phần đã lưu được giữ lại.", "ACADEMIC_PROFILE_CHANGED");
  }
}

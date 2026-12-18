import { academicProfile } from "@/lib/server/academic-profile";
import { withSession } from "@/lib/server/session";
import { readJsonBody } from "@/lib/server/body";
import { pinKnowledge } from "@/lib/server/knowledge-store";
import { beginGeneration, publishedGeneration } from "@/lib/server/store";
import { cleanupPublishedOperations } from "@/lib/server/temporary-cleanup";
import { AppError } from "@/lib/server/errors";
import { aiDailyCallLimit } from "@/lib/server/ai-admission";
import type { GenerationIntent, GenerationOperation } from "@/lib/shared/types";
import { ADAPTIVE_QUIZ_PROFILE, BOUNDED_QUIZ_PROFILE, NEMOTRON_COMPACT_PLAN, NEMOTRON_QUIZ_COVERAGE_PLAN } from "@/lib/shared/limits";
import { createBoundedQuiz } from "@/lib/server/bounded-quiz";
import type { QuizBudgetInput } from "@/lib/shared/quiz-budget";

export const runtime = "nodejs";
export async function POST(request: Request) {
  return withSession(request, async (session) => {
    const input = await readJsonBody<Pick<GenerationOperation, "id" | "documentId" | "sourceMd5" | "kind"> &
      { intent?: GenerationIntent; resumeSaved?: boolean; continuing?: boolean; quizProfile?: GenerationOperation["quizProfile"];
        sourceFormat?: "layout-v2"; knowledgeId?: string; budgetSource?: QuizBudgetInput; budgetNonce?: string }>(request, 2_500_000);
    if (!input || (input.intent !== undefined && !["fresh", "resume"].includes(input.intent)))
      throw new AppError(400, "Yêu cầu tạo học liệu không hợp lệ.");
    const intent = input.intent ?? (input.continuing || input.resumeSaved ? "resume" : "fresh");
    if (intent === "fresh" && input.intent !== "fresh")
      throw new AppError(409, "Tải lại Margin trước khi bắt đầu lượt tạo học liệu mới.");
    if (intent === "resume") {
      const artifact = await publishedGeneration(session.accessToken, input);
      if (artifact) return Response.json({ artifact });
    }
    // Requests from an older browser must finish with that browser's wire format.
    const fresh = intent === "fresh";
    const freshPlan = input.kind === "quiz" ? NEMOTRON_QUIZ_COVERAGE_PLAN : NEMOTRON_COMPACT_PLAN;
    const supportsAdaptive = input.quizProfile === ADAPTIVE_QUIZ_PROFILE;
    const bounded = fresh && input.kind === "quiz" && process.env.MARGIN_BOUNDED_QUIZ === "1";
    if (fresh && input.quizProfile === BOUNDED_QUIZ_PROFILE && !bounded)
      throw new AppError(409, "Cấu hình tạo câu hỏi đã đổi. Tải lại Margin trước khi tạo.");
    if (bounded && (input.quizProfile !== BOUNDED_QUIZ_PROFILE || !input.budgetSource))
      throw new AppError(409, "Tải lại Margin để lập ngân sách trước khi tạo câu hỏi.");
    const profile = fresh ? academicProfile(input.kind) : undefined;
    if (profile && (input.sourceFormat !== "layout-v2" || !input.knowledgeId))
      throw new AppError(409, "Cần bản ghi nguồn theo chương để mở lượt học thuật. Kiểm tra lớp chữ và tải lại tài liệu.");
    const plan = bounded && input.budgetSource ? createBoundedQuiz({ ...input, id: input.budgetNonce || "" }, input.budgetSource, !!profile) : undefined;
    if (plan && plan.id !== input.id) throw new AppError(409, "Ngân sách câu hỏi không khớp mã phiên.");
    const quizProfile = plan ? BOUNDED_QUIZ_PROFILE : fresh && input.kind === "quiz" && supportsAdaptive &&
      process.env.MARGIN_ADAPTIVE_QUIZ === "1" ? ADAPTIVE_QUIZ_PROFILE : undefined;
    const summaryVerification = fresh && input.kind === "summary" && process.env.MARGIN_VERIFY_SUMMARY === "1";
    const sourceFormat = fresh && input.sourceFormat === "layout-v2" ? input.sourceFormat : undefined;
    const knowledge = fresh && sourceFormat && input.knowledgeId && (plan || summaryVerification) &&
      process.env.MARGIN_KNOWLEDGE === "1" ? await pinKnowledge(session, input, input.knowledgeId, ...(profile ? [true] as const : [])) : undefined;
    const verificationOptions = { ...(profile ? { academicProfile: profile } : {}), ...(sourceFormat ? { sourceFormat } : {}), ...(knowledge ? { knowledge } : {}),
      ...(plan ? { quizBudget: plan.quizBudget } : {}),
      ...(summaryVerification ? { summaryVerification: 1 as const } : {}) };
    const operation = await beginGeneration(session.sub, session.accessToken, input, !fresh,
      fresh ? "source-spans-v1" : undefined, fresh ? freshPlan : undefined, quizProfile,
      ...((plan || summaryVerification || sourceFormat) ? [verificationOptions] as const : []));
    if (fresh && (operation.executionPlan !== freshPlan || operation.quizProfile !== quizProfile ||
        operation.academicProfile?.version !== profile?.version || operation.academicProfile?.policy !== profile?.policy ||
         operation.academicProfile?.specialist !== profile?.specialist ||
        operation.sourceFormat !== sourceFormat || operation.knowledge?.id !== knowledge?.id))
      throw new AppError(409, "Lượt này đã được bắt đầu với cấu hình cũ. Chọn tiếp tục hoặc tạo lượt mới.");
    if (operation.quizProfile && input.quizProfile !== operation.quizProfile &&
        !(intent === "resume" && input.quizProfile === BOUNDED_QUIZ_PROFILE && operation.quizProfile === ADAPTIVE_QUIZ_PROFILE))
      throw new AppError(409, "Tải lại Margin để tiếp tục lượt tạo học liệu này.");
    if (intent === "fresh") try {
      const result = await cleanupPublishedOperations(session.accessToken, operation.documentId, operation.id);
      if (result.deleted || result.failed) console.info("ai_published_cleanup", { operationId: operation.id, ...result });
    } catch { console.warn("ai_published_cleanup_deferred", { operationId: operation.id }); }
    console.info("ai_generation_opened", { operationId: operation.id, kind: operation.kind, intent,
      executionPlan: operation.executionPlan, at: new Date().toISOString() });
    return Response.json({ operation, ...(operation.kind === "quiz" ? { dailyCallLimit: aiDailyCallLimit() } : {}) });
  });
}

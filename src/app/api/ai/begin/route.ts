import { withSession } from "@/lib/server/session";
import { readJsonBody } from "@/lib/server/body";
import { beginGeneration, publishedGeneration } from "@/lib/server/store";
import { cleanupPublishedOperations } from "@/lib/server/temporary-cleanup";
import { AppError } from "@/lib/server/errors";
import { aiDailyCallLimit } from "@/lib/server/ai-admission";
import type { GenerationIntent, GenerationOperation } from "@/lib/shared/types";
import { ADAPTIVE_QUIZ_PROFILE, NEMOTRON_COMPACT_PLAN, NEMOTRON_QUIZ_COVERAGE_PLAN } from "@/lib/shared/limits";

export const runtime = "nodejs";
export async function POST(request: Request) {
  return withSession(request, async (session) => {
    const input = await readJsonBody<Pick<GenerationOperation, "id" | "documentId" | "sourceMd5" | "kind"> &
      { intent?: GenerationIntent; resumeSaved?: boolean; continuing?: boolean; quizProfile?: GenerationOperation["quizProfile"] }>(request, 4000);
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
    const quizProfile = fresh && input.kind === "quiz" && supportsAdaptive &&
      process.env.MARGIN_ADAPTIVE_QUIZ === "1" ? ADAPTIVE_QUIZ_PROFILE : undefined;
    const operation = await beginGeneration(session.sub, session.accessToken, input, !fresh,
      fresh ? "source-spans-v1" : undefined, fresh ? freshPlan : undefined, quizProfile);
    if (fresh && (operation.executionPlan !== freshPlan || operation.quizProfile !== quizProfile))
      throw new AppError(409, "Lượt này đã được bắt đầu với cấu hình cũ. Chọn tiếp tục hoặc tạo lượt mới.");
    if (operation.quizProfile && input.quizProfile !== operation.quizProfile)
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

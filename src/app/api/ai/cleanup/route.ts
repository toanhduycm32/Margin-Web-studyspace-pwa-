import { withSession } from "@/lib/server/session";
import { readJsonBody } from "@/lib/server/body";
import { cleanupCompletedOperation, clearQuizUnderstanding } from "@/lib/server/temporary-cleanup";
import { AppError } from "@/lib/server/errors";

export const runtime = "nodejs";
export const maxDuration = 300;

export async function POST(request: Request) {
  return withSession(request, async (session) => {
    const body = await readJsonBody<{ kind?: "quiz-understanding"; artifactId: string; operationId: string;
      documentId: string; sourceMd5: string }>(request, 2048);
    if (!body) throw new AppError(400, "Yêu cầu dọn bản ghi tạm không hợp lệ.");
    if (body.kind === "quiz-understanding") {
      const result = await clearQuizUnderstanding(session, body);
      console.info("ai_understanding_cleanup", { operationId: body.operationId, ...result });
      return Response.json(result);
    }
    const result = await cleanupCompletedOperation(session.accessToken, body);
    console.info("ai_temporary_cleanup", { operationId: body.operationId, ...result });
    return Response.json(result);
  });
}

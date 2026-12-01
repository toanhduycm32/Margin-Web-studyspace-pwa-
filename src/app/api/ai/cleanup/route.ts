import { withSession } from "@/lib/server/session";
import { readJsonBody } from "@/lib/server/body";
import { cleanupCompletedOperation } from "@/lib/server/temporary-cleanup";
import { AppError } from "@/lib/server/errors";

export const runtime = "nodejs";
export const maxDuration = 300;

export async function POST(request: Request) {
  return withSession(request, async (session) => {
    const body = await readJsonBody<{ artifactId: string; operationId: string;
      documentId: string; sourceMd5: string }>(request, 2048);
    if (!body) throw new AppError(400, "Yêu cầu dọn bản ghi tạm không hợp lệ.");
    const result = await cleanupCompletedOperation(session.accessToken, body);
    console.info("ai_temporary_cleanup", { operationId: body.operationId, ...result });
    return Response.json(result);
  });
}

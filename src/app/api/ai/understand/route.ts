import { withSession } from "@/lib/server/session";
import { readJsonBody } from "@/lib/server/body";
import { AppError } from "@/lib/server/errors";
import { aiRouteSignal } from "@/lib/server/execution-policy";
import { prepareSemantic } from "@/lib/server/semantic-understanding";
import { logAiFailure } from "@/lib/server/ai-diagnostics";
import { MAX_CHUNK_REQUEST_BYTES } from "@/lib/shared/limits";
import { GenerationContinuation } from "@/lib/server/generation-checkpoints";

export const runtime = "nodejs";
export const maxDuration = 300;

export async function POST(request: Request) {
  return withSession(request, async (session) => {
    const body = await readJsonBody<Parameters<typeof prepareSemantic>[1]>(request, MAX_CHUNK_REQUEST_BYTES);
    if (!body) throw new AppError(400, "Yêu cầu hiểu tài liệu không hợp lệ.");
    try {
      const { ref, reused } = await prepareSemantic(session, body, aiRouteSignal(request.signal));
      return Response.json({ ref, reused });
    }
    catch (error) {
      if (error instanceof GenerationContinuation)
        return Response.json({ pending: true, stage: error.message }, { status: 202 });
      logAiFailure("understand", session.sub, body.operationId, error);
      throw error;
    }
  });
}

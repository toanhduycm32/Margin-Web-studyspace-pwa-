import { withSession } from "@/lib/server/session";
import { AppError } from "@/lib/server/errors";
import { processChunk, type ChunkInput } from "@/lib/server/pipeline";
import { readJsonBody } from "@/lib/server/body";
import { logAiFailure } from "@/lib/server/ai-diagnostics";
import { MAX_CHUNK_REQUEST_BYTES } from "@/lib/shared/limits";
import { aiRouteSignal } from "@/lib/server/execution-policy";
import { GenerationContinuation } from "@/lib/server/generation-checkpoints";

export const runtime = "nodejs";
export const maxDuration = 300;

export async function POST(request: Request) {
  return withSession(request, async (session) => {
    const body = await readJsonBody<ChunkInput>(request, MAX_CHUNK_REQUEST_BYTES);
    if (!body) throw new AppError(400, "Invalid processing request.");
    // Leave time for an explicit failure response before Vercel's hard timeout.
    const signal = aiRouteSignal(request.signal);
    try {
      const result = await processChunk(session, body, signal);
      return Response.json(result, { status: "pending" in result ? 202 : 200 });
    }
    catch (error) {
      if (error instanceof GenerationContinuation)
        return Response.json({ pending: true, stage: error.message }, { status: 202 });
      logAiFailure("chunk", session.sub, body.operationId, error);
      throw error;
    }
  });
}

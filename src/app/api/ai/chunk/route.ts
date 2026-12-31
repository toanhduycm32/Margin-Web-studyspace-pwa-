import { withSession } from "@/lib/server/session";
import { AppError } from "@/lib/server/errors";
import { chunkResponse, processChunk, type ChunkInput } from "@/lib/server/pipeline";
import { readJsonBody } from "@/lib/server/body";
import { logAiFailure } from "@/lib/server/ai-diagnostics";
import { MAX_CHUNK_REQUEST_BYTES } from "@/lib/shared/limits";
import { GenerationContinuation } from "@/lib/server/generation-checkpoints";
import {catalogAuthorDelivery} from "@/lib/server/nemotron-study-profile";

export const runtime = "nodejs";
export const maxDuration = 300;

export async function POST(request: Request) {
  return withSession(request, async (session) => {
    if(catalogAuthorDelivery())throw new AppError(409,"Mở Học tập trong Reader để tạo bằng worker Catalog.");
    const body = await readJsonBody<ChunkInput>(request, MAX_CHUNK_REQUEST_BYTES);
    if (!body) throw new AppError(400, "Invalid processing request.");
    if(body.kind==="quiz" && body.repair!==undefined)throw new AppError(409,"Hãy mở lại lượt tạo để tiếp tục từ bản lưu.");
    const signal = request.signal;
    try {
      if ("mode" in body && (body.mode === "section-v1" || body.mode === "section-v2")) {
        const { sectionStep } = await import("@/lib/server/section-quiz-controller");
        const result = await sectionStep(session,body as unknown as import("@/lib/shared/section-quiz").SectionRequest,signal);
        return Response.json(result,{ status:result.manifest ? 200 : 202 });
      }
      const result = await processChunk(session, body, signal);
      return Response.json(chunkResponse(result,body.kind), { status: "pending" in result ? 202 : 200 });
    }
    catch (error) {
      if (error instanceof GenerationContinuation)
        return Response.json({ pending: true, stage: error.message }, { status: 202 });
      logAiFailure("chunk", session.sub, body.operationId, error);
      throw error;
    }
  });
}

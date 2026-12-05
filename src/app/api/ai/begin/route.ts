import { withSession } from "@/lib/server/session";
import { readJsonBody } from "@/lib/server/body";
import { beginGeneration, publishedGeneration } from "@/lib/server/store";
import { cleanupPublishedOperations } from "@/lib/server/temporary-cleanup";
import { AppError } from "@/lib/server/errors";
import type { GenerationIntent, GenerationOperation } from "@/lib/shared/types";

export const runtime = "nodejs";
export async function POST(request: Request) {
  return withSession(request, async (session) => {
    const input = await readJsonBody<Pick<GenerationOperation, "id" | "documentId" | "sourceMd5" | "kind"> &
      { intent?: GenerationIntent; resumeSaved?: boolean; continuing?: boolean }>(request, 4000);
    if (!input || (input.intent !== undefined && !["fresh", "resume"].includes(input.intent)))
      throw new AppError(400, "Yêu cầu tạo học liệu không hợp lệ.");
    const intent = input.intent ?? (input.continuing || input.resumeSaved ? "resume" : "fresh");
    if (intent === "resume") {
      const artifact = await publishedGeneration(session.accessToken, input);
      if (artifact) return Response.json({ artifact });
    }
    // Requests from an older browser must finish with that browser's wire format.
    const requireExisting = input.intent === "resume" || (!input.intent && input.resumeSaved === true);
    const operation = await beginGeneration(session.sub, session.accessToken, input, requireExisting,
      input.intent === "fresh" ? "source-spans-v1" : undefined);
    if (intent === "fresh") try {
      const result = await cleanupPublishedOperations(session.accessToken, operation.documentId, operation.id);
      if (result.deleted || result.failed) console.info("ai_published_cleanup", { operationId: operation.id, ...result });
    } catch { console.warn("ai_published_cleanup_deferred", { operationId: operation.id }); }
    return Response.json({ operation });
  });
}

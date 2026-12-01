import { withSession } from "@/lib/server/session";
import { readJsonBody } from "@/lib/server/body";
import { beginGeneration } from "@/lib/server/store";
import { cleanupAbandonedOperations } from "@/lib/server/temporary-cleanup";
import type { GenerationOperation } from "@/lib/shared/types";

export const runtime = "nodejs";
export async function POST(request: Request) {
  return withSession(request, async (session) => {
    const input = await readJsonBody<Pick<GenerationOperation, "id" | "documentId" | "sourceMd5" | "kind">>(request, 4000);
    const operation = await beginGeneration(session.sub, session.accessToken, input);
    try {
      const result = await cleanupAbandonedOperations(session.accessToken, operation.documentId, operation.id);
      if (result.deleted || result.failed) console.info("ai_abandoned_cleanup", result);
    } catch { console.warn("ai_abandoned_cleanup_deferred"); }
    return Response.json({ operation });
  });
}

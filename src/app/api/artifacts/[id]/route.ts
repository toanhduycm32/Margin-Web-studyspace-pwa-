import { artifactRead } from "@/lib/server/quiz-view";
import { withSession } from "@/lib/server/session";
import { getArtifact } from "@/lib/server/store";

export const runtime = "nodejs";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  return withSession(request, async (session) => {
    const { id } = await context.params;
    const result=await artifactRead(session, await getArtifact(session.accessToken, id));
    return Response.json(result,{headers:{"Cache-Control":"private, no-store"}});
  });
}

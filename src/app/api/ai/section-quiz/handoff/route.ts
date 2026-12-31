import { withSession } from "@/lib/server/session";
import { control } from "@/lib/server/section-quiz-worker";
import { readJsonBody } from "@/lib/server/body";
import { paused } from "@/lib/server/section-quiz-runtime-store";
export const runtime = "nodejs";
export async function POST(request: Request) {
  return withSession(request, async session => {
    const data = await readJsonBody<Parameters<typeof control>[1]>(request,4096);
    if (!data || !request.headers.get("X-Margin-Session")) throw paused();
    return Response.json(await control(session,data,request.signal));
  });
}

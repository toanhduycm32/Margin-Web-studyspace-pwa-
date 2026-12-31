import { withSession } from "@/lib/server/session";
import { journalPage, ux, type Details } from "@/lib/server/runtime-journal";
import { readJsonBody } from "@/lib/server/body";
import { paused, runtimeAvailable } from "@/lib/server/section-quiz-runtime-store";
import { sectionJournal } from "@/lib/server/section-quiz-controller";
import { signMap } from "@/lib/server/crypto";

export const runtime = "nodejs";
export async function GET(request: Request) {
  return withSession(request,async session => {
    if (!runtimeAvailable() || !request.headers.get("X-Margin-Session")) throw paused();
    const q = new URL(request.url).searchParams;
    for(const k of q.keys())if(q.getAll(k).length!==1)throw paused();
    const operationId = q.get("operationId"), cursor = q.get("cursor");
    const trace = operationId ? await sectionJournal(session,{operationId,
      documentId:q.get("documentId") || "",sourceMd5:q.get("sourceMd5") || ""},-1) : null;
    const page = journalPage(session.sub,operationId,cursor,q.get("correlation"));
    return Response.json({ ...page, ...(!cursor && trace ? { status:trace.status, totals:trace.totals, publication:trace.publication, publicationState:trace.publicationState, unknown:trace.unknown, inFlight:trace.inFlight, control:trace.control,
      signedEvents:trace.events.map(e => "attempt" in e ? { ...e, attempt:signMap([session.sub,e.attempt]) } : e) } : {}) },{headers:{"Cache-Control":"private, no-store"}});
  });
}
export async function POST(request: Request) {
  return withSession(request,async session => {
    if (!runtimeAvailable() || !request.headers.get("X-Margin-Session")) throw paused();
    const body = await readJsonBody<{ id:string; kind:string } & Details>(request,1024);
    if (!body) throw paused();
    ux(session.sub,body.id,body.kind,body);
    return Response.json({ received:true });
  });
}

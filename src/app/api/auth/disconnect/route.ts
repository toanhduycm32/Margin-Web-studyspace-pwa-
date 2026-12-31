import { clearPickerCookie, clearSessionCookie, withSession } from "@/lib/server/session";
import { revokeGoogle } from "@/lib/server/google";

export const runtime = "nodejs";

export async function POST(request: Request) {
  return withSession(request, async (session) => {
    if(process.env.VERCEL && process.env.MARGIN_HOSTED_CATALOG==="1"){
      const {callWorker}=await import("@/lib/server/hosted-sandbox.mjs");
      const {subject}=await import("@/lib/server/section-quiz-runtime-store");
      const result=await callWorker({owner:subject(session.sub),command:{action:"disconnect"}});
      if(!result.data?.disconnected)throw Error("Revocation pending");
    }
    if (process.env.MARGIN_RUNTIME_DB) (await import("@/lib/server/section-quiz-worker")).revokeJobs(session.sub);
    await revokeGoogle(session.refreshToken);
    const response = Response.json({ connected: false });
    response.headers.append("Set-Cookie", clearSessionCookie());
    response.headers.append("Set-Cookie", clearPickerCookie());
    return response;
  });
}

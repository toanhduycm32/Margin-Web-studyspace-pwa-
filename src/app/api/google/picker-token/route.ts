import { startOAuth } from "@/lib/server/oauth";
import { clearPickerCookie, readPickerGrant, withSession } from "@/lib/server/session";

export const runtime = "nodejs";

export async function POST(request: Request) {
  return withSession(request, async (session) => {
    if (new URL(request.url).searchParams.get("resume") !== "1") return startOAuth(session);
    const accessToken = readPickerGrant(request, session);
    return Response.json({ accessToken }, { headers: { "Set-Cookie": clearPickerCookie() } });
  });
}

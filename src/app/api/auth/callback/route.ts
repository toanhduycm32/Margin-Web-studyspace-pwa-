import { appOrigin, isAuthorizedEmail } from "@/lib/server/config";
import { exchangeCode, exchangePickerCode, googleIdentity, revokeGoogle } from "@/lib/server/google";
import { oauthTransaction } from "@/lib/server/oauth";
import { clearNonceCookie, pickerCookie, readSession, sessionCookie } from "@/lib/server/session";

export const runtime = "nodejs";

export async function GET(request: Request) {
  let destination: URL;
  try { destination = new URL("/", appOrigin()); }
  catch { return Response.json({ error: "APP_ORIGIN is not configured." }, { status: 503 }); }
  const cookies: string[] = [];
  let outcome = "failed";
  try {
    const url = new URL(request.url);
    const code = url.searchParams.get("code");
    const { picker, verifier } = oauthTransaction(request);
    if (picker) outcome = "picker-failed";
    if (!code || url.searchParams.has("error")) throw new Error("OAuth code is missing.");
    if (picker) {
      const { session, renewed } = await readSession(request);
      if (picker.sub !== session.sub || picker.connectedAt !== session.connectedAt) throw new Error("Account changed.");
      const token = await exchangePickerCode(code, verifier, session.sub);
      if (token === session.accessToken) throw new Error("Expected a separate Picker token.");
      cookies.push(pickerCookie(session, token));
      if (renewed) cookies.push(sessionCookie(session));
      destination.searchParams.set("auth", "picker");
    } else {
      const tokens = await exchangeCode(code, verifier);
      const identity = await googleIdentity(tokens.accessToken);
      if (!isAuthorizedEmail(identity.email)) {
        await revokeGoogle(tokens.refreshToken).catch(() => {});
        outcome = "not-authorized";
        throw new Error("Google account is not authorized.");
      }
      cookies.push(sessionCookie({ sub: identity.sub, email: identity.email.toLowerCase(),
        ...tokens, connectedAt: new Date().toISOString() }));
      destination.searchParams.set("auth", "connected");
    }
  } catch {
    destination.searchParams.set("auth", outcome);
  }
  const response = new Response(null, { status: 302, headers: {
    Location: destination.toString(), "Cache-Control": "no-store", "Referrer-Policy": "no-referrer",
  } });
  response.headers.append("Set-Cookie", clearNonceCookie());
  for (const cookie of cookies) response.headers.append("Set-Cookie", cookie);
  return response;
}

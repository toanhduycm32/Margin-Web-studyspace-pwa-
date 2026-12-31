import { appOrigin, isAuthorizedEmail } from "./config";
import { seal, signMap, unseal } from "./crypto";
import { AppError, failure } from "./errors";
import { refreshAccessToken, withGoogleTokenRefresh } from "./google";

export type Session = {
  sub: string;
  email: string;
  refreshToken: string;
  accessToken: string;
  expiresAt: number;
  connectedAt: string;
};

const SESSION_COOKIE = "margin_session";
const NONCE_COOKIE = "margin_oauth_nonce";
const PICKER_COOKIE = "margin_picker";

function cookieValue(request: Request, name: string): string | null {
  const pair = request.headers.get("cookie")?.split(";").map((item) => item.trim())
    .find((item) => item.startsWith(`${name}=`));
  return pair ? pair.slice(name.length + 1) : null;
}

function secureFlag(): string { return appOrigin().startsWith("https:") ? "; Secure" : ""; }

export function sessionCookie(session: Session): string {
  return `${SESSION_COOKIE}=${seal(session)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000${secureFlag()}`;
}

export function clearSessionCookie(): string {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secureFlag()}`;
}

export function oauthNonceCookie(nonce: string): string {
  return `${NONCE_COOKIE}=${nonce}; Path=/api/auth/callback; HttpOnly; SameSite=Lax; Max-Age=600${secureFlag()}`;
}

export function clearNonceCookie(): string {
  return `${NONCE_COOKIE}=; Path=/api/auth/callback; HttpOnly; SameSite=Lax; Max-Age=0${secureFlag()}`;
}

export function readNonce(request: Request): string | null { return cookieValue(request, NONCE_COOKIE); }

// Hand off only the restricted grant to the same browser session, never via a URL.
export function pickerCookie(session: Session, accessToken: string): string {
  const value = seal({ type: "picker", sub: session.sub, connectedAt: session.connectedAt, accessToken,
    expiresAt: Date.now() + 90_000 });
  return `${PICKER_COOKIE}=${value}; Path=/api/google/picker-token; HttpOnly; SameSite=Strict; Max-Age=90${secureFlag()}`;
}

export function clearPickerCookie(): string {
  return `${PICKER_COOKIE}=; Path=/api/google/picker-token; HttpOnly; SameSite=Strict; Max-Age=0${secureFlag()}`;
}

export function readPickerGrant(request: Request, session: Session): string {
  const cookie = cookieValue(request, PICKER_COOKIE);
  if (cookie) try {
    const grant = unseal<{ type: string; sub: string; connectedAt: string; expiresAt: number; accessToken: string }>(cookie);
    if (grant.type === "picker" && grant.sub === session.sub && grant.connectedAt === session.connectedAt &&
        grant.expiresAt > Date.now() && grant.accessToken && grant.accessToken !== session.accessToken) return grant.accessToken;
  } catch { /* A malformed picker grant must never sign out the primary account. */ }
  throw new AppError(403, "Phiên chọn tệp đã hết hạn hoặc đã đổi tài khoản. Hãy chọn lại PDF.");
}

function validatedSession(request: Request): Session {
  const value = cookieValue(request, SESSION_COOKIE);
  if (!value) throw new AppError(401, "Connect your Google account first.");
  const session = unseal<Session>(value);
  const connectedAt = Date.parse(session?.connectedAt || "");
  if (!session || !session.sub || !session.email || !session.refreshToken || !session.accessToken ||
      !Number.isFinite(session.expiresAt) || !Number.isFinite(connectedAt) ||
      connectedAt > Date.now() + 300_000 || Date.now() - connectedAt > 30 * 24 * 60 * 60 * 1000 ||
      !isAuthorizedEmail(session.email)) {
    throw new AppError(401, "Session is invalid. Connect again.");
  }
  return session;
}

async function refreshSession(session: Session): Promise<{ session: Session; renewed: boolean }> {
  if (session.expiresAt > Date.now() + 90_000) return { session, renewed: false };
  const refreshed = await refreshAccessToken(session.refreshToken);
  return { session: { ...session, ...refreshed }, renewed: true };
}

const sessionChanged = () =>
  new AppError(409, "Phiên Google đã thay đổi. Tải lại trang để kiểm tra tài khoản trước khi tiếp tục.", "SESSION_CHANGED");

export async function readSession(request: Request, expected?: Pick<Session, "sub" | "connectedAt">): Promise<{ session: Session; renewed: boolean }> {
  const session = validatedSession(request);
  if (expected && (session.sub !== expected.sub || session.connectedAt !== expected.connectedAt)) throw sessionChanged();
  return refreshSession(session);
}

export function checkOrigin(request: Request): void {
  if (!["POST", "PATCH", "PUT", "DELETE"].includes(request.method)) return;
  if (request.headers.get("origin") !== appOrigin()) throw new AppError(403, "Request origin is not allowed.");
}

export async function withSession(request: Request,
  handler: (session: Session) => Promise<Response>): Promise<Response> {
  try {
    checkOrigin(request);
    const validated = validatedSession(request);
    // Reject a stale tab before token refresh or an authenticated handler.
    const marker = signMap(["tab-v1", validated.sub, validated.connectedAt]);
    const pinned = request.headers.get("X-Margin-Session");
    const path = new URL(request.url).pathname;
    const requiresMarker = request.method === "POST" && (path === "/api/library" || path.endsWith("/knowledge") ||
      path.endsWith("/attempts") || path.endsWith("/handoff")) ||
      request.method === "PATCH" && path.startsWith("/api/library/") || path === "/api/runtime-journal";
    if ((pinned !== null || requiresMarker) && pinned !== marker)
      throw sessionChanged();
    const { session, renewed } = await refreshSession(validated);
    const initialToken = session.accessToken;
    const response = await withGoogleTokenRefresh(session, () => handler(session));
    response.headers.set("Cache-Control", "no-store");
    if (path === "/api/auth/me") response.headers.set("X-Margin-Session", marker);
    if ((renewed || initialToken !== session.accessToken) && !response.headers.get("Set-Cookie")?.includes(`${SESSION_COOKIE}=`)) {
      response.headers.append("Set-Cookie", sessionCookie(session));
    }
    return response;
  } catch (error) {
    const response = failure(error);
    if (error instanceof AppError && error.status === 401) {
      try { response.headers.append("Set-Cookie", clearSessionCookie()); } catch { /* configuration is missing */ }
    }
    return response;
  }
}

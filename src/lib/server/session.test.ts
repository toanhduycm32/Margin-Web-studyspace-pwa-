import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { POST as start } from "@/app/api/auth/start/route";
import { GET as callback } from "@/app/api/auth/callback/route";
import { GET as me } from "@/app/api/auth/me/route";
import { GET as library } from "@/app/api/library/route";
import { GET as artifact } from "@/app/api/artifacts/[id]/route";
import { POST as picker } from "@/app/api/google/picker-token/route";
import { GOOGLE_SCOPES, PICKER_SCOPES } from "./google";
import { sessionCookie } from "./session";

beforeEach(() => {
  vi.stubEnv("APP_ORIGIN", "http://localhost:3000");
  vi.stubEnv("OWNER_EMAIL", "owner@example.com");
  vi.stubEnv("AUTHORIZED_GOOGLE_EMAILS", undefined);
  vi.stubEnv("GOOGLE_CLIENT_ID", "test-client-id");
  vi.stubEnv("GOOGLE_CLIENT_SECRET", "test-client-secret");
  vi.stubEnv("SESSION_SECRET", Buffer.alloc(32, 5).toString("base64"));
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("Google account session", () => {
  it("binds OAuth callback to a nonce and returns a private session", async () => {
    const started = await start(new Request("http://localhost:3000/api/auth/start", {
      method: "POST", headers: { Origin: "http://localhost:3000" },
    }));
    expect(started.status).toBe(200);
    const authUrl = new URL((await started.json()).url);
    expect(authUrl.origin).toBe("https://accounts.google.com");
    expect(authUrl.searchParams.get("redirect_uri")).toBe("http://localhost:3000/api/auth/callback");
    expect(authUrl.searchParams.get("scope")?.split(" ")).toEqual([
      "openid", "email", "https://www.googleapis.com/auth/drive.file",
      "https://www.googleapis.com/auth/drive.appdata",
    ]);
    expect(authUrl.searchParams.get("access_type")).toBe("offline");
    expect(authUrl.searchParams.get("code_challenge_method")).toBe("S256");
    const state = authUrl.searchParams.get("state");
    const nonceCookie = started.headers.get("set-cookie")!.split(";")[0];
    expect(state).toBeTruthy();
    expect(nonceCookie).toContain("margin_oauth_nonce=");

    const fetchMock = vi.fn(async (url: string, _options?: RequestInit) => {
      if (url.includes("oauth2.googleapis.com/token")) return Response.json({
        access_token: "short-access", refresh_token: "private-refresh", expires_in: 3600, scope: GOOGLE_SCOPES,
      });
      if (url.includes("openidconnect.googleapis.com/v1/userinfo")) return Response.json({
        sub: "google-sub-123", email: "owner@example.com", email_verified: true,
      });
      throw new Error(`Unexpected URL: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    const returned = await callback(new Request(`http://localhost:3000/api/auth/callback?code=example&state=${encodeURIComponent(state!)}`, {
      headers: { Cookie: nonceCookie },
    }));
    expect(returned.status).toBe(302);
    const verifier = new URLSearchParams(String(fetchMock.mock.calls[0][1]?.body)).get("code_verifier")!;
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(authUrl.href).not.toContain(verifier);
    expect(createHash("sha256").update(verifier).digest("base64url")).toBe(authUrl.searchParams.get("code_challenge"));
    expect(returned.headers.get("location")).toBe("http://localhost:3000/?auth=connected");
    const sessionPair = returned.headers.get("set-cookie")!.match(/margin_session=[^;]+/)?.[0];
    expect(sessionPair).toBeTruthy();
    expect(sessionPair).not.toContain("private-refresh");
    const status = await me(new Request("http://localhost:3000/api/auth/me", { headers: { Cookie: sessionPair! } }));
    expect(status.status).toBe(200);
    expect((await status.json()).email).toBe("owner@example.com");
  });

  it("rejects a cross-site connection request", async () => {
    const response = await start(new Request("http://localhost:3000/api/auth/start", {
      method: "POST", headers: { Origin: "https://another-site.example" },
    }));
    expect(response.status).toBe(403);
  });

  it("keeps two authorized browser sessions and their Drive libraries isolated concurrently", async () => {
    vi.stubEnv("AUTHORIZED_GOOGLE_EMAILS", "alice@example.com,bob@example.com");
    const starts = await Promise.all(["alice", "bob"].map(() => start(new Request("http://localhost:3000/api/auth/start", {
      method: "POST", headers: { Origin: "http://localhost:3000" },
    }))));
    const states = await Promise.all(starts.map(async (response) => ({
      state: new URL((await response.json()).url).searchParams.get("state")!,
      nonce: response.headers.get("set-cookie")!.match(/margin_oauth_nonce=[^;]+/)![0],
    })));
    const fetchMock = vi.fn(async (url: string | URL, options?: RequestInit) => {
      const target = String(url);
      if (target.includes("oauth2.googleapis.com/token")) {
        const code = new URLSearchParams(String(options?.body)).get("code")!;
        return Response.json({ access_token: `access-${code}`, refresh_token: `refresh-${code}`,
          expires_in: 3600, scope: GOOGLE_SCOPES });
      }
      const token = new Headers(options?.headers).get("Authorization")?.replace("Bearer ", "");
      const user = token?.split("-")[1];
      if (target.includes("openidconnect.googleapis.com/v1/userinfo")) return Response.json({
        sub: `sub-${user}`, email: `${user}@example.com`, email_verified: true,
      });
      if (target.includes("/drive/v3/files?")) {
        const name = new URL(target).searchParams.get("q") || "";
        if (name.includes("artifact-")) return Response.json({ files: [] });
        return Response.json({ files: [{ id: `record-${user}`, description: `${user}'s PDF`,
          appProperties: { kind: "document", documentId: `file${user}12345678` } }] });
      }
      throw new Error(`Unexpected URL: ${target}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    const callbacks = await Promise.all(["alice", "bob"].map((user, index) => callback(new Request(
      `http://localhost:3000/api/auth/callback?code=${user}&state=${encodeURIComponent(states[index].state)}`,
      { headers: { Cookie: states[index].nonce } },
    ))));
    const cookies = callbacks.map((response) => response.headers.get("set-cookie")!.match(/margin_session=[^;]+/)![0]);
    const requests = cookies.map((cookie) => ({ headers: { Cookie: cookie } }));
    const [aliceMe, bobMe, aliceLibrary, bobLibrary] = await Promise.all([
      me(new Request("http://localhost:3000/api/auth/me", requests[0])),
      me(new Request("http://localhost:3000/api/auth/me", requests[1])),
      library(new Request("http://localhost:3000/api/library", requests[0])),
      library(new Request("http://localhost:3000/api/library", requests[1])),
    ]);
    expect((await aliceMe.json()).email).toBe("alice@example.com");
    expect((await bobMe.json()).email).toBe("bob@example.com");
    expect((await aliceLibrary.json()).documents[0].name).toBe("alice's PDF");
    expect((await bobLibrary.json()).documents[0].name).toBe("bob's PDF");
    const beforeSwitch = fetchMock.mock.calls.length;
    const oldTab = aliceMe.headers.get("X-Margin-Session")!;
    expect(oldTab).toBeTruthy();
    expect(oldTab).not.toBe(bobMe.headers.get("X-Margin-Session"));
    const { withSession } = await import("./session");
    for (const path of ["library", "library/sharedpdf/knowledge", "ai/begin"]) {
      const swapped = await withSession(new Request("http://localhost:3000/api/" + path, {
        method: "POST", headers: { Cookie: cookies[1], Origin: "http://localhost:3000", "X-Margin-Session": oldTab },
      }), async () => { throw new Error("stale tab reached storage"); });
      expect(swapped.status).toBe(409);
      expect(swapped.headers.has("set-cookie")).toBe(false);
    }
    expect(fetchMock.mock.calls.length).toBe(beforeSwitch);
    const otherArtifact = await artifact(new Request("http://localhost:3000/api/artifacts/22222222-2222-2222-2222-222222222222", requests[0]),
      { params: Promise.resolve({ id: "22222222-2222-2222-2222-222222222222" }) });
    expect(otherArtifact.status).toBe(404);
  });

  it("revokes an existing session when its email is removed from the allowlist", async () => {
    const { sessionCookie } = await import("./session");
    const cookie = sessionCookie({ sub: "sub-alice", email: "alice@example.com", accessToken: "a",
      refreshToken: "r", expiresAt: Date.now() + 3600_000, connectedAt: new Date().toISOString() });
    vi.stubEnv("AUTHORIZED_GOOGLE_EMAILS", "bob@example.com");
    const response = await me(new Request("http://localhost:3000/api/auth/me", { headers: { Cookie: cookie } }));
    expect(response.status).toBe(401);
  });

  it("expires an old encrypted session even if a raw cookie is replayed", async () => {
    const { sessionCookie } = await import("./session");
    const cookie = sessionCookie({ sub: "sub-owner", email: "owner@example.com", accessToken: "a",
      refreshToken: "r", expiresAt: Date.now() + 3600_000,
      connectedAt: new Date(Date.now() - 31 * 24 * 60 * 60 * 1000).toISOString() });
    const response = await me(new Request("http://localhost:3000/api/auth/me", { headers: { Cookie: cookie } }));
    expect(response.status).toBe(401);
  });

  it("denies an unlisted Google account before creating a session", async () => {
    vi.stubEnv("AUTHORIZED_GOOGLE_EMAILS", "alice@example.com");
    const started = await start(new Request("http://localhost:3000/api/auth/start", {
      method: "POST", headers: { Origin: "http://localhost:3000" },
    }));
    const state = new URL((await started.json()).url).searchParams.get("state")!;
    const nonce = started.headers.get("set-cookie")!.match(/margin_oauth_nonce=[^;]+/)![0];
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes("oauth2.googleapis.com/token")) return Response.json({
        access_token: "access-bob", refresh_token: "refresh-bob", expires_in: 3600, scope: GOOGLE_SCOPES,
      });
      if (url.includes("openidconnect.googleapis.com/v1/userinfo")) return Response.json({
        sub: "sub-bob", email: "bob@example.com", email_verified: true,
      });
      if (url.includes("oauth2.googleapis.com/revoke")) return new Response(null, { status: 200 });
      throw new Error(`Unexpected URL: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    const response = await callback(new Request(`http://localhost:3000/api/auth/callback?code=bob&state=${encodeURIComponent(state)}`,
      { headers: { Cookie: nonce } }));
    expect(response.headers.get("location")).toBe("http://localhost:3000/?auth=not-authorized");
    expect(response.headers.get("set-cookie")).not.toContain("margin_session=");
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes("oauth2.googleapis.com/revoke"))).toBe(true);
  });
});

describe("restricted Google Picker authorization", () => {
  const origin = "http://localhost:3000";
  const primary = (sub = "sub-owner", time = new Date().toISOString()) =>
    sessionCookie({ sub, email: "owner@example.com", accessToken: "server-access", refreshToken: "server-refresh",
      expiresAt: Date.now() + 3600_000, connectedAt: time }).split(";")[0];
  const post = (cookie: string, resume = false, site = origin) => picker(new Request(
    origin + "/api/google/picker-token" + (resume ? "?resume=1" : ""), { method: "POST", headers: { Cookie: cookie, Origin: site } }));
  async function begin() {
    const session = primary();
    const result = await post(session);
    const json = await result.json();
    expect(json).not.toHaveProperty("accessToken");
    const url = new URL(json.url);
    expect(url.searchParams.get("redirect_uri")).toBe(origin + "/api/auth/callback");
    expect(url.searchParams.get("login_hint")).toBe("sub-owner");
    expect(url.searchParams.get("scope")).toBe(PICKER_SCOPES);
    expect(url.searchParams.get("access_type")).toBe("online");
    expect(url.searchParams.get("include_granted_scopes")).toBe("false");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    const nonce = result.headers.get("set-cookie")!.split(";")[0];
    const href = origin + "/api/auth/callback?code=one&state=" + encodeURIComponent(url.searchParams.get("state")!);
    return { session, nonce, href, url };
  }
  function mockGrant(scope = PICKER_SCOPES, sub = "sub-owner") {
    const google = vi.fn(async (url: string, options?: RequestInit) => {
      if (url.endsWith("/token")) return Response.json({ access_token: "picker-only", scope, expires_in: 3600 });
      if (url.endsWith("/userinfo") && new Headers(options?.headers).get("Authorization") === "Bearer picker-only")
        return Response.json({ sub });
      throw new Error("Unexpected request");
    });
    vi.stubGlobal("fetch", google);
    return google;
  }
  it("hands off only a subject-matched grant on an authenticated same-origin POST", async () => {
    const { session, nonce, href, url } = await begin();
    const google = mockGrant();
    const response = await callback(new Request(href, { headers: { Cookie: session + "; " + nonce } }));
    expect(response.headers.get("location")).toBe(origin + "/?auth=picker");
    expect(response.headers.get("set-cookie")).not.toContain("picker-only");
    const verifier = new URLSearchParams(String(google.mock.calls[0][1]?.body)).get("code_verifier")!;
    expect(createHash("sha256").update(verifier).digest("base64url")).toBe(url.searchParams.get("code_challenge"));
    const grant = response.headers.get("set-cookie")!.match(/margin_picker=[^;]+/)![0];
    expect(response.headers.get("set-cookie")).toContain("Path=/api/google/picker-token; HttpOnly; SameSite=Strict");
    const cookie = session + "; " + grant;
    expect((await post(cookie, true, "https://foreign.example")).status).toBe(403);
    expect((await post(primary("sub-other") + "; " + grant, true)).status).toBe(403);
    expect((await post(primary("sub-owner", new Date(Date.now() - 100_000).toISOString()) + "; " + grant, true)).status).toBe(403);
    const token = await post(cookie, true);
    expect(await token.json()).toEqual({ accessToken: "picker-only" });
    expect(token.headers.get("Cache-Control")).toBe("no-store");
    expect(token.headers.get("set-cookie")).toContain("Max-Age=0");
    expect((await post(session, true)).status).toBe(403);
  });
  it.each([[GOOGLE_SCOPES, "sub-owner"], [PICKER_SCOPES, "sub-other"], ["", "sub-owner"],
    [PICKER_SCOPES + " another.scope", "sub-owner"]])("rejects unqualified scope or account %s %s", async (scope, sub) => {
    const { session, nonce, href } = await begin();
    mockGrant(scope, sub);
    const result = await callback(new Request(href, { headers: { Cookie: session + "; " + nonce } }));
    expect(result.headers.get("location")).toBe(origin + "/?auth=picker-failed");
    expect(result.headers.get("set-cookie")).not.toContain("margin_picker=");
    expect(result.headers.get("set-cookie")).not.toContain("margin_session=");
  });
  it("rejects a swapped session, a mismatched nonce and an unexpected issuer before exchange", async () => {
    const first = await begin(), second = await begin();
    const google = mockGrant();
    for (const [href, cookie] of [[first.href, primary("sub-other") + "; " + first.nonce],
      [first.href, first.session + "; " + second.nonce],
      [first.href + "&iss=https://foreign.example", first.session + "; " + first.nonce]]) {
      const result = await callback(new Request(href, { headers: { Cookie: cookie } }));
      expect(result.headers.get("set-cookie")).not.toContain("margin_picker=");
    }
    expect(google).not.toHaveBeenCalled();
  });
});

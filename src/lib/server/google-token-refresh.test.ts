import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { driveFetch, withGoogleTokenRefresh } from "./google";
import { readSession, sessionCookie, withSession } from "./session";

beforeEach(() => {
  vi.stubEnv("APP_ORIGIN", "http://localhost:3000");
  vi.stubEnv("OWNER_EMAIL", "owner@example.com");
  vi.stubEnv("AUTHORIZED_GOOGLE_EMAILS", undefined);
  vi.stubEnv("GOOGLE_CLIENT_ID", "test-client-id");
  vi.stubEnv("GOOGLE_CLIENT_SECRET", "test-client-secret");
  vi.stubEnv("SESSION_SECRET", Buffer.alloc(32, 5).toString("base64"));
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("Drive token life across long inference", () => {
  it("refreshes before saving after a long request and returns the renewed private session", async () => {
    const started = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(started);
    const cookie = sessionCookie({ sub: "owner-sub", email: "owner@example.com", accessToken: "old-access",
      refreshToken: "private-refresh", expiresAt: started + 300_000, connectedAt: new Date(started).toISOString() });
    const fetchMock = vi.fn(async (url: string | URL, options: RequestInit) => {
      if (String(url).includes("oauth2.googleapis.com/token")) return Response.json({ access_token: "new-access", expires_in: 3600 });
      expect(new Headers(options.headers).get("Authorization")).toBe("Bearer new-access");
      return Response.json({ id: "saved-checkpoint" });
    });
    vi.stubGlobal("fetch", fetchMock);
    const response = await withSession(new Request("http://localhost:3000/api/example", { headers: { Cookie: cookie } }), async (session) => {
      const capturedToken = session.accessToken;
      clock.mockReturnValue(started + 600_000);
      return driveFetch(capturedToken, "https://www.googleapis.com/drive/v3/files", { method: "POST", body: "checkpoint" });
    });
    expect(response.status).toBe(200);
    expect((await response.json()).id).toBe("saved-checkpoint");
    const renewed = response.headers.get("set-cookie")!;
    expect(renewed).toContain("HttpOnly"); expect(renewed).not.toContain("private-refresh");
    const restored = await readSession(new Request("http://localhost:3000/api/auth/me", { headers: { Cookie: renewed } }));
    expect(restored.session.accessToken).toBe("new-access");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("deduplicates refresh per request without crossing concurrent accounts", async () => {
    const seen: string[] = [], refreshed: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string | URL, options: RequestInit) => {
      if (String(url).includes("oauth2.googleapis.com/token")) {
        const refresh = new URLSearchParams(String(options.body)).get("refresh_token")!;
        refreshed.push(refresh); await Promise.resolve();
        return Response.json({ access_token: `new-${refresh}`, expires_in: 3600 });
      }
      seen.push(new Headers(options.headers).get("Authorization")!);
      return Response.json({ ok: true });
    }));
    await Promise.all(["alice", "bob"].map((user) => withGoogleTokenRefresh({ accessToken: `old-${user}`,
      refreshToken: user, expiresAt: Date.now() - 1 }, async () => {
      await Promise.all([1, 2].map(() => driveFetch(`old-${user}`, "https://www.googleapis.com/drive/v3/files")));
    })));
    expect(refreshed.sort()).toEqual(["alice", "bob"]);
    expect(seen.sort()).toEqual(["Bearer new-alice", "Bearer new-alice", "Bearer new-bob", "Bearer new-bob"]);
  });

  it("never replaces a token that does not belong to the current context", async () => {
    const fetchMock = vi.fn(async (_url, options: RequestInit) => {
      expect(new Headers(options.headers).get("Authorization")).toBe("Bearer unrelated-token");
      return Response.json({ ok: true });
    });
    vi.stubGlobal("fetch", fetchMock);
    await withGoogleTokenRefresh({ accessToken: "owner-token", refreshToken: "owner-refresh", expiresAt: 0 },
      () => driveFetch("unrelated-token", "https://www.googleapis.com/drive/v3/files"));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["userRateLimitExceeded", 429, "DRIVE_RATE_LIMIT"],
    ["dailyLimitExceeded", 503, "DRIVE_DAILY_LIMIT"],
    ["insufficientFilePermissions", 403, undefined],
  ])("distinguishes Drive 403 reason %s without replaying the request", async (reason, status, code) => {
    const fetchMock = vi.fn(async () => Response.json({ error: { errors: [{ reason }] } }, { status: 403 }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(driveFetch("owner-token", "https://www.googleapis.com/drive/v3/files"))
      .rejects.toMatchObject({ status, code });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

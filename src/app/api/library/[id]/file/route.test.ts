import { afterEach, describe, expect, it, vi } from "vitest";
import { GET, HEAD } from "./route";
import { driveFetch } from "@/lib/server/google";
import { sessionCookie } from "@/lib/server/session";
import { checkedPdf, getDocumentRecord } from "@/lib/server/store";

vi.mock("@/lib/server/store", () => ({
  getDocumentRecord: vi.fn(async () => ({ record: { schema: 1 }, meta: { id: "record12345678" } })),
  checkedPdf: vi.fn(async () => ({ size: "100", mimeType: "application/pdf" })),
}));
vi.mock("@/lib/server/google", async (original) => ({
  ...await original<typeof import("@/lib/server/google")>(), driveFetch: vi.fn(),
}));

afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks(); });

describe("PDF verification cache", () => {
  it("discards individually valid ranges when the revision changes, even within a read or the cache TTL", async () => {
    vi.stubEnv("APP_ORIGIN", "http://localhost:3000");
    vi.stubEnv("AUTHORIZED_GOOGLE_EMAILS", "alice@example.com");
    vi.stubEnv("SESSION_SECRET", Buffer.alloc(32, 8).toString("base64"));
    const cookie = sessionCookie({ sub: "alice", email: "alice@example.com",
      accessToken: "test-reading", refreshToken: "test-refresh", expiresAt: Date.now() + 3600_000,
      connectedAt: new Date().toISOString() });
    const context = { params: Promise.resolve({ id: "replaced123" }) };
    const request = (range: string, tag?: string) => GET(new Request("http://localhost:3000/api/library/replaced123/file", {
      headers: { Cookie: cookie, Range: range, ...(tag && { "If-Match": tag }) },
    }), context);
    const original = { id: "replaced123", name: "book.pdf", size: "10", mimeType: "application/pdf",
      version: "9007199254740992", md5Checksum: "a".repeat(32) };
    const replacement = { ...original, version: "9007199254740993", md5Checksum: "b".repeat(32) };
    const first = `"${original.version}-${original.md5Checksum}"`;
    const second = `"${replacement.version}-${replacement.md5Checksum}"`;
    const media = (data: string, range: string) => new Response(data, { status: 206, headers: { "Content-Range": range } });
    vi.mocked(checkedPdf).mockResolvedValue(original);
    vi.mocked(driveFetch).mockResolvedValueOnce(media("%PDF-", "bytes 0-4/10"));
    const head = await request("bytes=0-4", first);
    expect(head.status).toBe(206);
    expect(head.headers.get("etag")).toBe(first);
    expect(await head.text()).toBe("%PDF-");
    vi.mocked(checkedPdf).mockResolvedValue(replacement);
    vi.mocked(driveFetch).mockResolvedValueOnce(media("newer", "bytes 5-9/10"));
    const changed = await request("bytes=5-9", first);
    expect(changed.status).toBe(412);
    expect(await changed.text()).not.toContain("newer");
    expect((await request("bytes=5-9", first)).status).toBe(412);
    expect((await request("bytes=5-9")).status).toBe(428);
    expect(vi.mocked(driveFetch)).toHaveBeenCalledTimes(2);
    vi.mocked(driveFetch).mockResolvedValueOnce(media("newer", "bytes 5-9/10"));
    expect(await (await request("bytes=5-9", second)).text()).toBe("newer");
    // The content changed and reverted during the read. Its checksum alone cannot detect this.
    vi.mocked(driveFetch).mockImplementationOnce(async () => {
      vi.mocked(checkedPdf).mockResolvedValue({ ...replacement, version: "9007199254740995" });
      return media("other", "bytes 5-9/10");
    });
    expect((await request("bytes=5-9", second)).status).toBe(412);
  });
  it("never reuses one account's verified file for another account's token", async () => {
    vi.stubEnv("APP_ORIGIN", "http://localhost:3000");
    vi.stubEnv("AUTHORIZED_GOOGLE_EMAILS", "alice@example.com,bob@example.com");
    vi.stubEnv("SESSION_SECRET", Buffer.alloc(32, 8).toString("base64"));
    const cookie = (sub: string, email: string) => sessionCookie({ sub, email,
      accessToken: `token-${sub}`, refreshToken: `refresh-${sub}`, expiresAt: Date.now() + 3600_000,
      connectedAt: new Date().toISOString() });
    const request = (value: string) => new Request("http://localhost:3000/api/library/shared123/file", {
      method: "HEAD", headers: { Cookie: value },
    });
    const context = { params: Promise.resolve({ id: "shared123" }) };
    const [alice, bob] = await Promise.all([
      HEAD(request(cookie("alice", "alice@example.com")), context),
      HEAD(request(cookie("bob", "bob@example.com")), context),
    ]);
    expect(alice.status).toBe(200);
    expect(bob.status).toBe(200);
    expect(vi.mocked(getDocumentRecord).mock.calls.map(([token]) => token).sort())
      .toEqual(["token-alice", "token-bob"]);
    expect(vi.mocked(checkedPdf).mock.calls.map(([token]) => token).sort())
      .toEqual(["token-alice", "token-bob"]);
  });
});

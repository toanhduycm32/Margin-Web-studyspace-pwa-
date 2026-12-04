import { expect, it, vi } from "vitest";
import { POST } from "./route";
import { processChunk } from "@/lib/server/pipeline";
import { GenerationContinuation } from "@/lib/server/generation-checkpoints";

vi.mock("@/lib/server/session", () => ({
  withSession: (_request: Request, run: (session: unknown) => Promise<Response>) =>
    run({ sub: "test-account", accessToken: "test-token" }),
}));
vi.mock("@/lib/server/pipeline", () => ({ processChunk: vi.fn() }));

it("returns a continuation marker instead of treating a saved intermediate step as a signed map", async () => {
  vi.mocked(processChunk).mockRejectedValueOnce(new GenerationContinuation());
  const response = await POST(new Request("http://localhost/api/ai/chunk", {
    method: "POST", body: JSON.stringify({ operationId: "test" }),
  }));
  expect(response.status).toBe(202);
  expect(await response.json()).toEqual({ pending: true, stage: expect.any(String) });
});

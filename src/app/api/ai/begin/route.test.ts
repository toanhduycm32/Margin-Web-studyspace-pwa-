import { afterEach, expect, it, vi } from "vitest";
import { ADAPTIVE_QUIZ_PROFILE, NEMOTRON_QUIZ_COVERAGE_PLAN } from "@/lib/shared/limits";

const store = vi.hoisted(() => ({ beginGeneration: vi.fn(), publishedGeneration: vi.fn() }));
vi.mock("@/lib/server/store", () => store);
vi.mock("@/lib/server/temporary-cleanup", () => ({
  cleanupPublishedOperations: async () => ({ deleted: 0, failed: 0 }),
}));
vi.mock("@/lib/server/session", () => ({
  withSession: async (_request: Request, handle: (session: unknown) => Promise<Response>) =>
    handle({ sub: "subject", accessToken: "test-token" }),
}));

import { POST } from "./route";

const request = (body: Record<string, unknown>) => new Request("http://localhost:3000/api/ai/begin", {
  method: "POST", body: JSON.stringify({ kind: "quiz", id: "test-operation", documentId: "test-document", ...body }),
});
afterEach(() => { vi.unstubAllEnvs(); vi.resetAllMocks(); });

it("requires both an opted-in server and a capable client for a fresh adaptive Quiz", async () => {
  store.beginGeneration.mockImplementation(async (_sub, _token, input, _resume, _format, executionPlan, quizProfile) =>
    ({ ...input, executionPlan, quizProfile }));
  const configured = { intent: "fresh", quizProfile: ADAPTIVE_QUIZ_PROFILE };
  vi.stubEnv("MARGIN_ADAPTIVE_QUIZ", undefined);
  expect((await (await POST(request(configured))).json()).operation).not.toHaveProperty("quizProfile");
  vi.stubEnv("MARGIN_ADAPTIVE_QUIZ", "0");
  expect((await (await POST(request(configured))).json()).operation).not.toHaveProperty("quizProfile");
  vi.stubEnv("MARGIN_ADAPTIVE_QUIZ", "1");
  expect((await (await POST(request({ intent: "fresh" }))).json()).operation).not.toHaveProperty("quizProfile");
  expect((await (await POST(request(configured))).json()).operation).toMatchObject({
    executionPlan: NEMOTRON_QUIZ_COVERAGE_PLAN, quizProfile: ADAPTIVE_QUIZ_PROFILE,
  });
});

it("uses the saved profile after the switch is turned off and prevents older Readers from misplanning it", async () => {
  vi.stubEnv("MARGIN_ADAPTIVE_QUIZ", "0");
  store.beginGeneration.mockResolvedValue({ kind: "quiz", quizProfile: ADAPTIVE_QUIZ_PROFILE });
  const resumed = await POST(request({ intent: "resume", quizProfile: ADAPTIVE_QUIZ_PROFILE }));
  expect((await resumed.json()).operation.quizProfile).toBe(ADAPTIVE_QUIZ_PROFILE);
  expect(store.beginGeneration).toHaveBeenCalledWith("subject", "test-token", expect.anything(), true,
    undefined, undefined, undefined);
  await expect(POST(request({ intent: "resume" }))).rejects.toMatchObject({ status: 409 });
});

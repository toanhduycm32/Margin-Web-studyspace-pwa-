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
import { pinKnowledge } from "@/lib/server/knowledge-store";
vi.mock("@/lib/server/knowledge-store", () => ({ pinKnowledge: vi.fn() }));

const request = (body: Record<string, unknown>) => new Request("http://localhost:3000/api/ai/begin", {
  method: "POST", body: JSON.stringify({ kind: "quiz", id: "test-operation", documentId: "test-document", ...body }),
});
afterEach(() => { vi.unstubAllEnvs(); vi.resetAllMocks(); });

it("pins chapter support only on a negotiated new verified Summary and preserves the pin on resume", async () => {
  const pin = { id: "c".repeat(64), peers: ["d".repeat(64)] };
  vi.mocked(pinKnowledge).mockResolvedValue(pin);
  store.beginGeneration.mockImplementation(async (_sub, _token, input, _resume, _format, executionPlan, quizProfile, options) =>
    ({ kind: input.kind, executionPlan, quizProfile, ...options }));
  const body = { kind: "summary", intent: "fresh", sourceFormat: "layout-v2", knowledgeId: pin.id };
  vi.stubEnv("MARGIN_VERIFY_SUMMARY", "1");
  vi.stubEnv("MARGIN_KNOWLEDGE", "0");
  expect((await (await POST(request(body))).json()).operation).not.toHaveProperty("knowledge");
  vi.stubEnv("MARGIN_KNOWLEDGE", "1");
  const { operation } = await (await POST(request(body))).json();
  expect(operation).toMatchObject({ sourceFormat: body.sourceFormat, knowledge: pin, summaryVerification: 1 });
  vi.stubEnv("MARGIN_KNOWLEDGE", "0");
  store.beginGeneration.mockResolvedValue(operation);
  expect((await (await POST(request({ ...body, knowledgeId: "changed", intent: "resume" }))).json()).operation.knowledge).toEqual(pin);
  expect(pinKnowledge).toHaveBeenCalledTimes(1);
});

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

it("pins the academic profile from server prerequisites and ignores requested capabilities", async () => {
  const pin = { id: "c".repeat(64), peers: [] };
  vi.mocked(pinKnowledge).mockResolvedValue(pin);
  store.beginGeneration.mockImplementation(async (_sub, _token, input, _resume, _format, executionPlan, quizProfile, options) =>
    ({ kind: input.kind, executionPlan, quizProfile, ...options }));
  const body = { kind: "summary", intent: "fresh", sourceFormat: "layout-v2", knowledgeId: pin.id,
    academicProfile: { version: "academic-v1", specialist: "mistral" } };
  vi.stubEnv("MARGIN_VERIFY_SUMMARY", "1");
  vi.stubEnv("MARGIN_KNOWLEDGE", "1");
  vi.stubEnv("MARGIN_ACADEMIC_PROFILE", "0");
  expect((await (await POST(request(body))).json()).operation).not.toHaveProperty("academicProfile");
  vi.stubEnv("MARGIN_ACADEMIC_PROFILE", "1");
  vi.stubEnv("MARGIN_ACADEMIC_CHALLENGER", "minimax");
  await expect(POST(request({ ...body, knowledgeId: "" }))).rejects.toMatchObject({ status: 409 });
  const { operation } = await (await POST(request(body))).json();
  expect(operation.academicProfile).toEqual({ version: "academic-v1", policy: 2, specialist: "minimax" });
  expect(vi.mocked(pinKnowledge).mock.lastCall?.[3]).toBe(true);
});

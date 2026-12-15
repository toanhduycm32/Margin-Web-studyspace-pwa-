import { afterEach, expect, it, vi } from "vitest";
import { sourceWindow } from "../shared/source-context";
import { prepareAcademicContext } from "./academic-context";
import { developChapters } from "./chapter-knowledge";
import { GenerationContinuation, withGenerationCheckpoints, type CheckpointValue } from "./generation-checkpoints";
import { findAppData, readAppData } from "./google";
import { publishImmutableAppData } from "./immutable-appdata";
import { callNvidia, NEMOTRON_MODEL } from "./nvidia";

vi.mock("./google", () => ({ findAppData: vi.fn(), readAppData: vi.fn() }));
vi.mock("./immutable-appdata", () => ({ publishImmutableAppData: vi.fn() }));
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.resetAllMocks(); });

const direct = "Tốc độ phản ứng có thể tăng khi tăng nhiệt độ.";
const distant = "Tốc độ phản ứng không tăng nếu chất xúc tác biến tính, ngoại trừ trường hợp phục hồi.";
const selection = { pageCount: 14, candidates: 2, skipped: [], witnesses: [
  { page: 1, chapter: "Động học", text: direct },
  { page: 14, chapter: "Cấu trúc", text: distant },
] };
const current = developChapters("owner", "chemistry", "a".repeat(32), selection);
const [first, second] = current.units.map(unit => unit.id);
const request = { principal: { sub: "owner", accessToken: "token" }, library: { current, peers: [] },
  input: { kind: "quiz" as const, section: { id: "section-1", title: "Động học", startPage: 1, endPage: 1, source: "heading" as const },
    window: sourceWindow("Page 1\n" + direct, 1, 1), disputedPages: [] },
  reserve: async () => {}, onModel: () => {} };
const target = { claim: "Hiệu ứng nhiệt độ phụ thuộc trạng thái của chất xúc tác.",
  scope: "Cần phân biệt chất đã biến tính và đã phục hồi.",
  decision: "Khi nào tăng nhiệt độ còn có thể làm tăng tốc độ?", sources: [first, second] };
const checked = { checks: [{ index: 0, status: "supported", proof: [
  { id: first, quote: "có thể tăng" }, { id: second, quote: "nếu chất xúc tác biến tính" },
] }], gap: "Cơ chế phục hồi" };
const reply = (data: unknown) => Response.json({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(data) } }] });
function simulation() {
  vi.stubEnv("NVIDIA_API_KEY", "simulated");
  vi.stubEnv("SESSION_SECRET", Buffer.alloc(32, 3).toString("base64"));
  vi.stubEnv("MARGIN_LOCAL_LONG_RUNNING", "0");
  vi.mocked(findAppData).mockResolvedValue(null);
  vi.mocked(publishImmutableAppData).mockImplementation(async (_token, _name, value) => value);
  const fetch = vi.fn<typeof globalThis.fetch>();
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

it("retains cross-section conditions, reuses the signed chapter across tasks and freezes first inference on resume", async () => {
  const fetch = simulation();
  fetch.mockResolvedValueOnce(reply({ targets: [target] })).mockResolvedValueOnce(reply(checked))
    .mockResolvedValueOnce(reply({ proof: "checked" }));
  const entries = new Map<string, CheckpointValue>();
  const store = { read: async (key: string) => entries.get(key) ?? null,
    write: async (key: string, value: CheckpointValue) => { entries.set(key, value); } };
  const run = () => withGenerationCheckpoints(store, async () => {
    const context = await prepareAcademicContext(request);
    await callNvidia("unrelated next stage", 512, "none", request.reserve, undefined, undefined, true, undefined, NEMOTRON_MODEL);
    return context;
  });
  await expect(run()).rejects.toBeInstanceOf(GenerationContinuation);
  await expect(run()).rejects.toBeInstanceOf(GenerationContinuation);
  const [,name,saved,properties] = vi.mocked(publishImmutableAppData).mock.calls[0];
  vi.mocked(findAppData).mockResolvedValue({ name, id: "immutable", appProperties: properties });
  vi.mocked(readAppData).mockResolvedValue(saved);
  const result = await run();
  expect(result.context).toContain(distant);
  expect(result.context).toContain(direct);
  expect(result.focus).toEqual([target.decision]);
  expect(result.gap).toBe(checked.gap);
  expect(result.selected).toEqual(expect.arrayContaining([first, second]));
  expect(await run()).toEqual(result);
  const reused = await prepareAcademicContext({ ...request, input: { ...request.input, kind: "summary" } });
  expect(reused.context).toContain(target.claim);
  expect(fetch.mock.calls.map(([,init]) => JSON.parse(String(init?.body)).reasoning_effort)).toEqual(["high", "high", "none"]);
  expect(publishImmutableAppData).toHaveBeenCalledTimes(1);
  vi.mocked(readAppData).mockResolvedValue({ ...(saved as object), signature: "substituted" });
  await expect(prepareAcademicContext(request)).rejects.toMatchObject({ code: "STALE_KNOWLEDGE" });
  const revised = developChapters("owner", "chemistry", "b".repeat(32), selection);
  await expect(prepareAcademicContext({ ...request, library: { current: revised, peers: [] } }))
    .rejects.toMatchObject({ code: "STALE_KNOWLEDGE" });
  await expect(prepareAcademicContext({ ...request, principal: { sub: "other", accessToken: "else" } }))
    .rejects.toMatchObject({ code: "STALE_KNOWLEDGE" });
});

it.each(["wrong quote", "lost qualifier", "duplicate verdict", "unresolved"])("keeps %s out of reusable knowledge", async issue => {
  const fetch = simulation();
  const review = structuredClone(checked);
  if (issue === "wrong quote") review.checks[0].proof[1].quote = "hằng số phản ứng";
  if (issue === "lost qualifier") review.checks[0].proof.pop();
  if (issue === "duplicate verdict") review.checks.push(review.checks[0]);
  if (issue === "unresolved") review.checks[0].status = "unresolved";
  fetch.mockResolvedValueOnce(reply({ targets: [target] })).mockResolvedValueOnce(reply(review));
  const result = await prepareAcademicContext(request);
  expect(result.context).not.toContain(target.claim);
  expect(result.focus).toEqual([]);
  expect(result.limitations.length).toBeGreaterThan(0);
  expect(publishImmutableAppData).not.toHaveBeenCalled();
});

it("narrows empty exhausted work while keeping both sources available to High review", async () => {
  const fetch = simulation();
  fetch.mockResolvedValueOnce(Response.json({ choices: [{ finish_reason: "length", message: { content: "" } }] }))
    .mockResolvedValueOnce(reply({ targets: [target] })).mockResolvedValueOnce(reply(checked));
  const result = await prepareAcademicContext(request);
  const requests = fetch.mock.calls.map(([,init]) => JSON.parse(String(init?.body)));
  expect(requests.map(body => body.reasoning_effort)).toEqual(["high", "high", "high"]);
  expect(requests[1].messages[1].content).toContain("Chỉ chọn một quan hệ");
  expect(requests[1].messages[1].content).toContain(distant);
  expect(result.focus).toEqual([target.decision]);
  expect(result.limitations.length).toBeGreaterThan(0);
});

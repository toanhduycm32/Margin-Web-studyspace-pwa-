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
  connection: { kind: "exception", effect: "Ngoại lệ phục hồi làm đổi giới hạn khi áp dụng quy tắc nhiệt độ." },
  decision: "Khi nào tăng nhiệt độ còn có thể làm tăng tốc độ?", sources: [first, second] };
const checked = { checks: [{ index: 0, status: "supported", connectionSupported: true, proof: [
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
  expect(result.context).toContain(target.connection.effect);
  expect(result.blindEvidence).toContain(distant);
  expect(result.blindEvidence).not.toContain(target.decision);
  expect(result.blindEvidence).not.toContain(target.claim);
  expect(result.blindEvidence).not.toContain(target.connection.effect);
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

it.each(["wrong quote", "lost qualifier", "duplicate verdict", "unresolved", "unsupported connection", "no reason", "bare word"])("keeps %s out of reusable knowledge", async issue => {
  const fetch = simulation();
  const review = structuredClone(checked);
  if (issue === "wrong quote") review.checks[0].proof[1].quote = "hằng số phản ứng";
  if (issue === "lost qualifier") review.checks[0].proof.pop();
  if (issue === "duplicate verdict") review.checks.push(review.checks[0]);
  if (issue === "unresolved") review.checks[0].status = "unresolved";
  if (issue === "unsupported connection") review.checks[0].connectionSupported = false;
  if (issue === "bare word") review.checks[0].proof[0].quote = "tăng";
  fetch.mockResolvedValueOnce(reply({ targets: [issue === "no reason" ? { ...target, connection: undefined } : target] })).mockResolvedValueOnce(reply(review));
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

it.each([2, 20, 37])("recovers a condition at page %i, even outside both projected groups", async page => {
  const fetch = simulation();
  const caveat = "Ngoại lệ khi mẫu số thay đổi, không áp dụng phép so sánh ban đầu.";
  const witnesses = Array.from({ length: 40 }, (_, i) => ({ page: i + 1, chapter: "Phép đo",
    text: "Phép đo số " + (i + 1) + " có thể thay đổi theo điều kiện." }));
  const book = developChapters("owner", "numbers", "c".repeat(32), { pageCount: 40, candidates: 40, skipped: [], witnesses });
  const pages = witnesses.map(w => "Page " + w.page + "\n" + w.text + (w.page === page ? "\n\n" + caveat : ""));
  const window = sourceWindow(pages.join("\n\n"), 1, 40);
  fetch.mockImplementation(async () => reply({ targets: [] }));
  const result = await prepareAcademicContext({ ...request, library: { current: book, peers: [] }, input: { ...request.input, window } });
  expect(result.context).toContain(caveat);
  expect(result.context).toContain('"id":"p' + page + 'b2"');
  expect(result.focus).toEqual([]);
  expect(result.blindEvidence).toBe("");
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(publishImmutableAppData).not.toHaveBeenCalled();
});

it("returns whole list continuations, table context and provenance to Summary without importing exercises", async () => {
  const fetch = simulation().mockResolvedValueOnce(reply({ targets: [] }));
  const window = sourceWindow("Page 1\n" + direct + "\n\nBảng 1. Kết quả sau một tháng\nNhóm │ Tỷ lệ\nA │ 5%\nB │ 15%\n" +
    "Hình 3. Vùng so sánh.\n\nĐáp án C. Ngoại lệ giả.\n\n- Phép so sánh chỉ áp dụng",
    1, 1, { after: { page: 2, text: "khi giữ nguyên mẫu số.\n\n[No extractable text]" } }, { startPage: 1, endPage: 2 }, true);
  const result = await prepareAcademicContext({ ...request, input: { ...request.input, window, kind: "summary" } });
  const packet = JSON.parse(result.context.split("\n").at(-1)!);
  expect(packet.originals).toContainEqual([
    expect.objectContaining({ page: 1, text: "- Phép so sánh chỉ áp dụng" }),
    expect.objectContaining({ page: 2, text: "khi giữ nguyên mẫu số." }),
  ]);
  expect(packet.originals).toContainEqual([
    expect.objectContaining({ text: "Bảng 1. Kết quả sau một tháng" }),
    expect.objectContaining({ text: "Nhóm │ Tỷ lệ" }),
    expect.objectContaining({ text: "B │ 15%" }),
  ]);
  expect(result.context).toContain("Hình 3. Vùng so sánh.");
  expect(result.context).toContain("mức ban đầu, mẫu số");
  expect(result.context).not.toContain("Ngoại lệ giả");
  expect(result.limitations.join(" ")).toContain("không đọc được chữ");
  expect(fetch).toHaveBeenCalledTimes(1);
});

it("reuses unchanged inputs but tracks the actual cross-PDF exception and access boundary", async () => {
  const fetch = simulation().mockImplementation(async () => reply({ targets: [] }));
  const book = (documentId: string, chapter: string, text: string, version = "d") => developChapters("owner", documentId,
    version.repeat(32), { pageCount: 1, skipped: [], candidates: 1, witnesses: [{ page: 1, chapter, text }] });
  const main = book("main", "Động học", direct);
  const exception = book("second", "Ngoại lệ", distant);
  const unrelated = book("third", "Địa lý", "Bờ biển là ranh giới của phần đất liền.");
  const read = (peers: typeof current[]) => prepareAcademicContext({ ...request, library: { current: main, peers } });
  const result = await read([exception]);
  const distractor = await read([exception, unrelated]);
  const revised = await read([book("second", "Ngoại lệ", distant, "e")]);
  const removed = await read([]);
  expect(result.blindEvidence).toContain(distant);
  expect(distractor.blindEvidence).toEqual(result.blindEvidence);
  expect(result.blindEvidence).not.toEqual(revised.blindEvidence);
  expect(removed.blindEvidence).toBe("");
  expect(removed.context).not.toContain(distant);
  const names = vi.mocked(findAppData).mock.calls.map(([,name]) => name);
  expect(names[0]).toBe(names[1]);
  expect(new Set(names).size).toBe(3);
  expect(fetch).toHaveBeenCalledTimes(4);
});

it.each([
  { title: "Nội nha", text: "Viêm tuỷ có thể đi kèm đau tự phát trong trường hợp này.",
    required: ["trục chẩn đoán tủy", "trục quanh chóp", "trạng thái hệ thuật ngữ", "xử trí"] },
  { title: "Dịch tễ", text: "Tỷ lệ tăng từ 3% lên 5% khi đổi nhóm khảo sát.",
    required: ["Dịch tễ", "mức ban đầu", "mẫu số", "khoảng thời gian"] },
])("injects local distinctions in both High requests and composed context for $title", async ({ title, text, required }) => {
  const fetch = simulation();
  const book = developChapters("owner", "lesson", "c".repeat(32), { pageCount: 2, candidates: 2, skipped: [],
    witnesses: [{ page: 1, chapter: title, text },
      { page: 2, chapter: "Đau", text: "Đau chân là ngoại lệ của phân nhóm bóng đá." }] });
  const id = book.units[0].id;
  fetch.mockResolvedValueOnce(reply({ targets: [{ claim: text, scope: "Một trường hợp.", decision: "Phân biệt hai nhóm.", sources: [id] }] }))
    .mockResolvedValueOnce(reply({ checks: [{ index: 0, status: "supported", proof: [{ id, quote: text }] }] }));
  const input = { ...request.input, section: { ...request.input.section, title }, window: sourceWindow("Page 1\n" + text, 1, 1) };
  const result = await prepareAcademicContext({ ...request, library: { current: book, peers: [] }, input });
  const sent = fetch.mock.calls.map(([,init]) => JSON.parse(String(init?.body)).messages[1].content);
  expect(sent).toHaveLength(2);
  for (const prompt of [...sent, result.context]) {
    for (const term of required) expect(prompt).toContain(term);
    if (title === "Dịch tễ") expect(prompt).not.toContain("quanh chóp");
    expect(prompt).not.toContain("bóng đá");
  }
  expect(result.blindEvidence).toBe("");
});

it("shares overlapping cold readings, writes both checkpoints and keeps other operations separate", async () => {
  const fetch = simulation();
  fetch.mockImplementation(async () => {
    await new Promise(resolve => setTimeout(resolve, 20));
    return reply({ targets: [target] });
  });
  const start = (id: string) => {
    const entries = new Map<string, CheckpointValue>();
    const store = { read: async (key: string) => entries.get(key) ?? null,
      write: async (key: string, value: CheckpointValue) => { entries.set(key, value); } };
    const owner = { ...request, operation: { id } };
    const run = () => withGenerationCheckpoints(store, () => prepareAcademicContext(owner));
    return { entries, run };
  };
  const workers = [start("same"), start("same"), start("different")];
  const outcomes = await Promise.allSettled(workers.map(worker => worker.run()));
  expect(outcomes.every(r => r.status === "rejected" && r.reason instanceof GenerationContinuation)).toBe(true);
  expect(fetch).toHaveBeenCalledTimes(2);
  for (const worker of workers) expect([...worker.entries.keys()].filter(key => key.includes("-inference-"))).toHaveLength(1);
  fetch.mockImplementation(async () => {
    await new Promise(resolve => setTimeout(resolve, 20));
    return reply(checked);
  });
  const results = await Promise.all(workers.map(worker => worker.run()));
  expect(results.every(result => result.context.includes(target.claim))).toBe(true);
  expect(fetch).toHaveBeenCalledTimes(4);
  expect(await workers[1].run()).toEqual(results[1]);
  expect(fetch).toHaveBeenCalledTimes(4);
});

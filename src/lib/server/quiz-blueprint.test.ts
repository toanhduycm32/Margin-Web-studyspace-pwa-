import { afterEach, expect, it, vi } from "vitest";
import { indexDocumentSource } from "../shared/document-source";
import { sourceCatalog } from "../shared/source-catalog";
import { sourceWindow } from "../shared/source-context";
import type { QuizAssessmentOpportunity, QuizQuestionV2 } from "../shared/types";
import { nvidiaRequestIdentity, NEMOTRON_MODEL } from "./nvidia";
import { quizAssessmentSkills, sourcePulpCase } from "./quiz-assessment-skills";
import { blueprintGaps, parseQuizBlueprint, planQuizBlueprint, quizPlanningOutline, quizProfessionalContext } from "./quiz-blueprint";
import { reviewQuizEvidence } from "./quiz-evidence-review";
import { generateQuizV5 } from "./quiz-learning-v5";

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

const section = { id: "section-1", title: "Đánh giá nha chu", startPage: 1, endPage: 2, source: "heading" as const };
const window = sourceWindow("Page 1\n1. Dấu hiệu nha chu\n\nThăm dò đo độ sâu túi quanh răng.\n\n" +
  "Mất bám dính được ghi riêng; độ sâu thay đổi theo vị trí bờ lợi.", 1, 1,
{ after: { page: 2, text: "Chảy máu khi thăm dò là dấu hiệu viêm lợi." } }, section);
const input = { kind: "quiz" as const, section, window, disputedPages: [] };
const catalog = sourceCatalog(window.text, { startPage: 1, endPage: 1 }, true);

it("expands only visible, ordered same-page evidence ranges in the assessment plan", () => {
  const task = { topic: "Phép đo", k: "Hai phép đo phản ánh các đại lượng khác nhau.",
    q: "Hai phép đo khác nhau ở điểm nào?", priority: "essential", category: "theory", demand: "understand" };
  const parse = (e: string, s: string[] = []) =>
    parseQuizBlueprint(JSON.stringify({ targets: [{ ...task, e, s }] }), input, catalog);
  expect(parse("[p1b2–p1b3]")).toMatchObject([{ e: "p1b2", s: ["p1b3"] }]);
  expect(parse("p1b2", ["p1b2-p1b3"])).toMatchObject([{ e: "p1b2", s: ["p1b3"] }]);
  for (const id of ["p1b3-p1b2", "p1b2-p1b48", "p1b2-p2b1", "p2b1-p2b1"]) expect(parse(id)).toEqual([]);

  const text = "Page 1\n" + Array.from({ length: 10 }, (_, i) => `Ở lần đo thứ ${i + 1}, ghi nhận kết quả sau khi hiệu chuẩn.`).join(" ");
  const local = { ...input, window: sourceWindow(text, 1, 1, undefined, section, true) };
  const spans = sourceCatalog(local.window.text, { startPage: 1, endPage: 1 }, true);
  expect(spans.spans.size).toBe(10);
  const compact = (e: string, s: string[] = []) =>
    parseQuizBlueprint(JSON.stringify({ targets: [{ ...task, e, s }] }), local, spans);
  expect(compact("[p1b1s2–s4]", ["p1b1s4-s5"])).toMatchObject([
    { e: "p1b1s2", s: ["p1b1s3", "p1b1s4", "p1b1s5"] },
  ]);
  for (const id of ["p1b1s5-s3", "p1b1s1-s9", "p1b1s2-s33", "p1b1s2-4", "p1b1-s2", "p1b1s2-b2s4"])
    expect(compact(id)).toEqual([]);
  const raw = JSON.stringify({ targets: [{ ...task, e: "p1b1s1-p1b1s9" },
    { ...task, e: "p1b1s2-p1b1s4", s: ["p1b1s4-p1b1s5"] }] });
  expect(parseQuizBlueprint(raw, local, spans)).toMatchObject([
    { e: "p1b1s2", s: ["p1b1s3", "p1b1s4", "p1b1s5"] },
  ]);
});

it("fills sparse bounded slots only with distinct, grounded decisions and stops on an empty response", async () => {
  vi.stubEnv("NVIDIA_API_KEY", "test-key-only");
  const source = sourceWindow("Page 1\n1. Đo mẫu\nNhiệt tăng khi tốc độ khoan tăng.\n\n" +
    "2. Dự phòng\nDùng tấm chắn để tránh tiếp xúc.\n\n3. Xử trí\nDừng tiếp xúc và kiểm tra lại dụng cụ.", 1, 1);
  const local = { ...input, window: source };
  const spans = sourceCatalog(source.text, { startPage: 1, endPage: 1 }, true);
  const assessment = { applicability: "Khi thay đổi tốc độ khoan", misconception: "Lẫn tốc độ với kích thước",
    demonstration: "Nêu đúng chiều thay đổi của nhiệt." };
  const first = { topic: "Quan hệ giữa tốc độ và nhiệt", k: "Nhiệt tăng khi tốc độ khoan tăng.",
    q: "Nhiệt thay đổi ra sao khi tốc độ khoan tăng?", e: "p1b2", s: [], priority: "essential" as const,
    category: "theory" as const, demand: "understand" as const, format: "single_best" as const, assessment };
  const added = { ...first, e: "p1b4", topic: "Dự phòng", k: "Dùng tấm chắn để tránh tiếp xúc.",
    q: "Biện pháp gì giúp tránh tiếp xúc?", assessment: { applicability: "Trước khi tiếp xúc",
      misconception: "Nhầm dự phòng với xử trí", demonstration: "Chọn biện pháp dự phòng phù hợp." } };
  const prior = [{ ...first, id: "slot-3-2", ref: "t1" }];
  const fetch = vi.fn();
  const returnTasks = (targets: unknown[]) => fetch.mockResolvedValueOnce(Response.json({ choices: [{ finish_reason: "stop",
    message: { content: JSON.stringify({ targets }) } }] }));
  returnTasks([{ ...first, q: first.q.toUpperCase() }, added]);
  returnTasks([]);
  returnTasks([{ ...first, k: "Nhiệt tăng khi kích thước lỗ hàn tăng.", q: "Kích thước thay đổi làm nhiệt đổi thế nào?" }]);
  returnTasks([{ ...added, assessment: { ...assessment, demonstration: "" } }]);
  returnTasks([{ ...added, e: "p7b1" }]);
  vi.stubGlobal("fetch", fetch);
  const resume = (saved: QuizAssessmentOpportunity[], reuseOnly = false) => planQuizBlueprint(local, spans, "",
    { budget: { range: 2, limit: 3 }, prior: saved, covered: new Set(["slot-3-2"]), reuseOnly }, async () => {});
  const recovered = await resume(prior);
  expect(recovered.tasks).toEqual([prior[0], { ...added, id: "slot-3-1", ref: "t2" }]);
  expect(recovered.unselectedScopes).toEqual(["3. Xử trí"]);
  expect(recovered.unplannedManagement).toEqual([]);
  for (let i = 0; i < 4; i++) {
    const result = await resume(recovered.tasks);
    expect(result.tasks).toEqual(recovered.tasks);
    expect(result.unselectedScopes).toEqual(["3. Xử trí"]);
  }
  expect((await resume(recovered.tasks, true)).tasks).toEqual(recovered.tasks);
  const full = [...recovered.tasks, { ...added, e: "p1b6", ref: "t3", id: "slot-3-3" }];
  expect((await resume(full)).tasks).toEqual(full);
  expect(fetch).toHaveBeenCalledTimes(5);
});

it("keeps a substantive non-pulp task despite a short subject and a heading anchor", () => {
  const task = { topic: "Diễn giải phép đo", k: "Nha chu", q: "Phân biệt phép đo túi và mất bám dính",
    e: "p1b1,p1b2", s: ["p1b3", "p2b1", "p8b5"], priority: "essential", category: "theory", demand: "understand",
    format: "select_all" };
  const raw = JSON.stringify({ targets: [
    task, task, { ...task, q: "Mục tiếp theo sau mục dấu hiệu là gì?" },
    { ...task, e: "p2b1,p8b5", q: "Nhận diện dấu hiệu viêm lợi" }, { ...task, e: "p1b1", s: ["p2b1"] },
  ] });
  expect(parseQuizBlueprint(raw, input, catalog)).toMatchObject([{
    ref: "t1", e: "p1b2", s: ["p1b3", "p2b1"], format: "select_all",
    k: "Diễn giải phép đo · Phân biệt phép đo túi và mất bám dính",
  }]);
  const context = quizProfessionalContext(window, section.title);
  expect(context).toContain("độ sâu túi với mất bám dính");
  expect(context).not.toContain("thử cảm giác với tưới máu");
});

it("opts into the hosted schema without changing the legacy JSON-object identity", () => {
  const schema = { type: "object" };
  const request = (strict = false) => nvidiaRequestIdentity("blueprint", 100, "none", true, schema, NEMOTRON_MODEL, "sample", strict).request;
  expect(request()).toMatchObject({ response_format: { type: "json_object" } });
  expect(request(true)).toMatchObject({ response_format: { type: "json_schema", json_schema: { name: "sample", schema, strict: true } } });
});

it("routes the diagnostic scope instructions to V6 clinical pulp content", () => {
  const pulp = "Page 4\nViêm tủy có hồi phục gây đau buốt sau kích thích. Thử lạnh dương tính.";
  const current = quizAssessmentSkills(pulp, true);
  expect(current.ids).toContain("pulp-diagnostic-scope-v1");
  expect(current.author).toContain("Giữ mức chắc chắn");
  expect(current.review).toContain("Tìm một tình huống phù hợp với PDF");
  expect(quizAssessmentSkills(pulp).ids).not.toContain("pulp-diagnostic-scope-v1");
  expect(quizAssessmentSkills(window.coreText, true).ids).not.toContain("pulp-diagnostic-scope-v1");
});

it("binds cause groups and differential findings to their own source sections", () => {
  const source = "Page 3\n2.2. Yếu tố vật lý\n- Cơ học:\nMài răng với tay khoan bị dơ gây rung.\n" +
    "- Nhiệt độ: nhiệt có thể tỏa từ chất hàn.\n\nPage 6\n4.4.2. Thực thể\n" +
    "- Thử nghiệm tủy: (-)\n- X-quang: dây chằng vùng chóp giãn rộng.\n" +
    "4.4.3. Chẩn đoán phân biệt\n- Viêm quanh chóp không triệu chứng\n- Áp xe quanh chóp mạn\n" +
    "4.4.4. Điều trị\n- Mở tủy.";
  const outline = quizPlanningOutline(indexDocumentSource(source).flatMap(({ blocks }) => blocks), sourceCatalog(source));
  expect(outline.groups).toEqual([
    { heading: "2.2. Yếu tố vật lý", label: "Cơ học", body: ["p3b2", "p3b3"] },
    { heading: "2.2. Yếu tố vật lý", label: "Nhiệt độ", body: ["p3b4"] },
  ]);
  expect(outline.diagnosticLimits).toEqual([{ scope: "p6b4", heading: "4.4.3. Chẩn đoán phân biệt",
    anchor: "p6b2", support: ["p6b3", "p6b5", "p6b6"],
    findings: [{ heading: "4.4.2. Thực thể", body: ["p6b2", "p6b3"] }], differential: ["p6b5", "p6b6"],
  }]);
  const raw = JSON.stringify({ diagnosticTasks: [{ scope: "p6b4", topic: "Giới hạn kết luận dài ".repeat(10),
    k: "Thử tủy âm tính hỗ trợ nghi hoại tử, phim chưa đủ phân loại quanh chóp.",
    q: "Chọn nhận định về tủy và quanh chóp, rồi nêu thêm dữ kiện cần thu thập." }], targets: [{
      e: "p6b2", s: ["p6b3"], category: "clinical", demand: "apply", format: "single_best", priority: "essential",
      topic: "Đích trùng", k: "Thử tủy âm tính hỗ trợ nghi hoại tử, phim chưa đủ phân loại quanh chóp.",
      q: "Chọn nhận định về tủy và phạm vi kết luận quanh chóp.",
    }] });
  const clinicalWindow = sourceWindow(source.slice(source.indexOf("Page 6")), 6, 6);
  expect(parseQuizBlueprint(raw, { ...input, window: clinicalWindow }, sourceCatalog(source), outline.diagnosticLimits))
    .toMatchObject([{ topic: "4.4.3. Chẩn đoán phân biệt", e: "p6b2", s: ["p6b3", "p6b5", "p6b6"], category: "clinical", demand: "analyze",
      q: "Nhận định nào phù hợp nhất với các phát hiện về tủy và mô quanh chóp?",
      priority: "essential", format: "single_best" }]);
});

it("plans content from a missed management section without regenerating an existing blueprint", async () => {
  vi.stubEnv("NVIDIA_API_KEY", "test-key-only");
  const adjacent = { ...section, endPage: 3 };
  const source = sourceWindow("Page 2\n2.1.4. Xử trí\nNgừng tác nhân gây kích ứng khi phát hiện tiếp xúc.\n\n" +
    "2.2. Dự phòng\nDùng tấm chắn để giảm tiếp xúc trong lần thực hành sau.", 2, 2, {
    before: { page: 1, text: "2.1. Kích ứng do tiếp xúc\n2.1.1. Triệu chứng\nĐỏ khi tiếp xúc." },
    after: { page: 3, text: "2.3. Điều trị\nChỉ trình bày để kiểm phạm vi trang kề." },
  }, adjacent);
  const scoped = { ...input, window: source, section: adjacent };
  const passages = sourceCatalog(source.text, { startPage: 2, endPage: 2 }, true);
  const pages = indexDocumentSource(source.text);
  const outline = quizPlanningOutline(pages[1].blocks, passages, pages[0].blocks);
  expect(outline.management).toEqual([
    { heading: "2.1.4. Xử trí", subject: "2.1. Kích ứng do tiếp xúc", body: ["p2b2"] },
    { heading: "2.2. Dự phòng", body: ["p2b4"] },
  ]);
  const control = { topic: "Dự phòng tiếp xúc", k: "Tấm chắn làm giảm tiếp xúc trong lần thực hành sau.",
    q: "Biện pháp nào giúp giảm tiếp xúc trong lần thực hành sau?", e: "p2b4", s: [],
    priority: "essential", category: "theory", demand: "understand", format: "single_best" };
  const prior = parseQuizBlueprint(JSON.stringify({ targets: [control] }), scoped, passages);
  const added = { ...control, topic: "Xử trí kích ứng", k: "Ngừng tác nhân gây kích ứng khi phát hiện tiếp xúc.",
    q: "Cần làm gì với tác nhân gây kích ứng khi phát hiện tiếp xúc?", e: "p2b2", s: ["p3b2"], priority: "supporting" };
  const reply = (targets: unknown[]) => Response.json({ choices: [{ finish_reason: "stop",
    message: { content: JSON.stringify({ targets }) } }] });
  const fetch = vi.fn().mockResolvedValueOnce(reply([{ ...added, e: "p3b2" }, added, control]))
    .mockResolvedValueOnce(reply([]));
  vi.stubGlobal("fetch", fetch);
  const plan = () => planQuizBlueprint(scoped, passages, "", { prior }, async () => {});
  await expect(plan()).resolves.toMatchObject({ tasks: [prior[0], { ref: "t2", e: "p2b2", s: [], priority: "essential" }],
    unplannedManagement: [] });
  const request = JSON.parse(fetch.mock.calls[0][1].body);
  const prompt = request.messages[1].content;
  expect(request.response_format.json_schema.schema.properties.targets.items.properties.e.enum).toEqual(["p2b2"]);
  expect(prompt).toContain("2.1. Kích ứng do tiếp xúc");
  expect(prompt).toContain("[p2b2] Ngừng tác nhân");
  expect(prompt).not.toContain("[p2b4]");
  expect(prompt).not.toContain("[p3b2]");
  await expect(plan()).resolves.toEqual({ tasks: prior,
    unplannedManagement: ["2.1. Kích ứng do tiếp xúc · 2.1.4. Xử trí"] });
  expect(fetch).toHaveBeenCalledTimes(2);
});

it("repairs the source scope of an uncovered infectious-route task at its saved ID", async () => {
  const source = sourceWindow("Page 3\n2.1. Nhiễm khuẩn\n- Đường toàn thân: trong bệnh cúm, thương hàn.\n" +
    "- Tại chỗ: vi khuẩn vào tủy qua lỗ sâu.\n- Có thể viêm tủy vô căn: loạn dưỡng tủy răng.", 3, 3);
  const scoped = { ...input, window: source };
  const passages = sourceCatalog(source.text);
  const prior: QuizAssessmentOpportunity[] = [{
    id: "retained-id", ref: "t2", e: "p3b2", s: ["p3b3", "p3b4"], category: "theory", demand: "remember",
    format: "select_all", priority: "essential", topic: "Nhiễm khuẩn",
    k: "Nhiễm khuẩn gồm đường toàn thân, tại chỗ và viêm tủy vô căn.",
    q: "Theo bài, yếu tố nào thuộc nhóm nhiễm khuẩn gây viêm tủy răng?",
  }];
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const result = await planQuizBlueprint(scoped, passages, "", { prior }, async () => {});
  expect(result.tasks).toMatchObject([{ id: "retained-id", ref: "t2", s: ["p3b3", "p3b4"],
    q: expect.stringContaining("đường toàn thân hoặc đường tại chỗ"),
    k: expect.stringContaining("Mục vô căn nêu những tình trạng riêng") }]);
  expect(result.scopedStems).toEqual(new Set(["t2"]));
  const credited = await planQuizBlueprint(scoped, passages, "", { prior, covered: new Set(["retained-id"]) }, async () => {});
  expect(credited.tasks).toEqual(prior);
  expect(credited.scopedStems).toBeUndefined();
  expect(fetch).not.toHaveBeenCalled();
});

it("uses the continuation author request for missing essential work before optional gaps", () => {
  const foundational: QuizAssessmentOpportunity = { id: "required", ref: "t1", topic: "Điều kiện",
    k: "Đo khi mẫu đã hiệu chuẩn.", q: "Khi nào đo chỉ số trên mẫu?", e: "p1b1", s: [], category: "theory",
    format: "single_best", demand: "remember", priority: "essential" };
  const optional = { ...foundational, id: "optional", ref: "t2", priority: "supporting" as const };
  expect(blueprintGaps([optional, foundational], [])).toEqual([optional, foundational]);
  expect(blueprintGaps([optional, foundational], [], true)).toEqual([foundational]);
  expect(blueprintGaps([optional, foundational], [{ objectiveId: foundational.id }], true)).toEqual([optional]);
});

it("preserves the direct examination stem contract after the scoped opportunity is stored", async () => {
  const window = sourceWindow("Page 4\n3.1. Viêm tủy có hồi phục\n3.1.2. Thực thể\n" +
    "- Lỗ sâu chứa ngà mềm, có cảm giác buốt khi thăm đáy.\n- Thử lạnh có phản ứng.", 4, 4);
  const catalog = sourceCatalog(window.text);
  const prior: QuizAssessmentOpportunity[] = [{ id: "direct-exam", ref: "t1", e: "p4b3", s: ["p4b4"],
    category: "theory", format: "select_all", priority: "essential", demand: "understand", topic: "Dấu hiệu khám",
    k: "Khám thực thể ghi nhận tình trạng đáy lỗ sâu và đáp ứng khi thử lạnh.",
    q: "Những dấu hiệu thực thể nào ghi nhận được ở viêm tủy có hồi phục?" }];
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const plan = (saved: QuizAssessmentOpportunity[]) => planQuizBlueprint({ ...input, window }, catalog, "",
    { prior: saved, reuseOnly: true }, async () => {});
  const first = await plan(prior);
  expect(first.scopedStems).toEqual(new Set(["t1"]));
  expect(first.tasks[0].q).toContain("khám trực tiếp lỗ sâu");
  expect(first.tasks[0].id).toBe(prior[0].id);
  expect(await plan(first.tasks)).toEqual(first);
  expect(fetch).not.toHaveBeenCalled();
});

it("binds a pulp case to adjacent test and imaging findings explicitly cited by the task", () => {
  const spans = sourceCatalog("Page 7\n- Thử nghiệm tủy: (-)\n- X-quang: dây chằng vùng chóp giãn rộng.\n" +
    "- Chẩn đoán phân biệt: viêm quanh chóp.").spans;
  const task: QuizAssessmentOpportunity = { id: "pulp", ref: "t1", topic: "Thử tủy và phim",
    k: "Giới hạn kết luận về vùng chóp", q: "Chọn nhận định có căn cứ", e: "p7b1", s: ["p7b2", "p7b3"],
    category: "clinical", demand: "analyze", priority: "essential", format: "single_best" };
  expect(sourcePulpCase(task, spans)).toEqual({ kind: "pulp_test", text: "Thử tủy âm tính. X-quang: dây chằng vùng chóp giãn rộng.",
    evidence: ["p7b1", "p7b2"] });
  expect(sourcePulpCase({ ...task, category: "theory" }, spans)).toBeUndefined();
  expect(sourcePulpCase({ ...task, s: ["p7b3"] }, spans)).toBeUndefined();
  const assortedTests = sourceCatalog("Page 7\n- Thử lạnh: (-)\n- X-quang: dây chằng vùng chóp giãn rộng.").spans;
  expect(sourcePulpCase(task, assortedTests)).toBeUndefined();
  const pain = sourceCatalog("Page 5\n- Đau tự nhiên thành cơn, kéo dài vài phút đến hàng giờ, khoảng cách giữa các\n" +
    "cơn đau ngắn.\n- X-quang: phát hiện lỗ sâu. Vùng\nchóp có phản ứng nhẹ, dây chằng hơi giãn rộng.").spans;
  expect(sourcePulpCase({ ...task, e: "p5b1", s: ["p5b2", "p5b3", "p5b4"] }, pain)).toEqual({ kind: "pain_history",
    text: "Người bệnh đau tự nhiên thành cơn, kéo dài vài phút đến hàng giờ, khoảng cách giữa các cơn đau ngắn. X-quang: vùng chóp có phản ứng nhẹ, dây chằng hơi giãn rộng.",
    evidence: ["p5b1", "p5b2", "p5b3", "p5b4"],
  });
  expect(sourcePulpCase({ ...task, e: "p5b1", s: ["p5b3", "p5b4"] }, pain)).toBeUndefined();
});

it("preserves source-backed blueprint relations longer than 320 characters", () => {
  const k = [
    "Độ sâu túi được đo từ bờ lợi đến đáy túi. Mức mất bám dính được ghi riêng.",
    "Khi diễn giải số đo ở hai lần khám, đối chiếu vị trí bờ lợi với mốc giải phẫu để biết thay đổi thuộc về bờ lợi hay vị trí bám dính.",
    "Nếu chưa biết vị trí bờ lợi, giữ nhận định ở mức độ sâu đo được và tìm thêm dữ kiện trước khi đánh giá thay đổi mức mất bám dính.",
  ].join(" ");
  expect(k.length).toBeGreaterThan(320);
  const task = { topic: "Đánh giá nha chu", k, q: "Giải thích ý nghĩa của thay đổi độ sâu túi.",
    e: "p1b3", s: ["p1b2"], priority: "essential", category: "theory", demand: "understand",
    format: "single_best" };
  expect(parseQuizBlueprint(JSON.stringify({ targets: [task] }), input, catalog))
    .toMatchObject([{ k, e: "p1b3", s: ["p1b2"] }]);
});

it("links the exact parts of wrapped list citations only within a continuous page block", () => {
  const text = "Page 5\n- Khoảng cách giữa các\ncơn đau ngắn.\n- Cường độ thay đổi\n\nđo lại sau đó.\n- Đau về đêm.\nchuyển sang ghi nhận khác.";
  const catalog = sourceCatalog(text, { startPage: 5, endPage: 5 }, true);
  expect([...catalog.continuations]).toEqual([["p5b1", "p5b2"], ["p5b2", "p5b1"]]);
  expect(catalog.spans.get("p5b2")?.text).toBe("cơn đau ngắn.");
  expect(sourceCatalog(text).continuations.size).toBe(0);
});

it("resolves ordered-ID proof across two blocks and refuses an out-of-window ID or key mismatch", async () => {
  vi.stubEnv("NVIDIA_API_KEY", "test-key-only");
  const item: QuizQuestionV2 = {
    id: "item", question: "Thay đổi độ sâu túi có luôn chứng minh thay đổi mất bám dính không?",
    options: ["Không", "Có, trong tất cả trường hợp", "Chỉ khi đo được chảy máu"], correctOptionIds: [0],
    responseType: "single_best", selectionCount: null, questionFamily: "conceptual", cognitiveDemand: "understand",
    difficulty: "intermediate", explanation: "Bờ lợi ảnh hưởng độ sâu; mất bám dính được ghi riêng.",
    optionExplanations: ["Có biến bờ lợi", "Chưa giữ điều kiện", "Thăm dò chảy máu đo việc khác"],
    sourceExcerpt: "Thăm dò đo độ sâu túi quanh răng.", startPage: 1, endPage: 1,
  };
  const reply = (keys: number[], proofIds: string[]) => Response.json({ choices: [{ finish_reason: "stop",
    message: { content: JSON.stringify({ reviews: [{ id: 1, status: "supported", keys, proofIds }] }) },
  }] });
  const fetch = vi.fn().mockResolvedValueOnce(reply([3], ["p1b2", "p1b3"]))
    .mockResolvedValueOnce(reply([3], ["p1b2", "p3b1"]))
    .mockResolvedValueOnce(reply([2], ["p1b2", "p1b3"]));
  vi.stubGlobal("fetch", fetch);
  const solve = () => reviewQuizEvidence([item], catalog, window, async () => {}, undefined, undefined,
    { guidance: "Phân biệt đại lượng đo.", objectiveAnchors: new Map(), spanProof: true });
  const result = await solve();
  expect(result.questions[0].sourceLocations?.map(({ spanId }) => spanId)).toEqual(["p1b2", "p1b3"]);
  await expect(solve()).resolves.toMatchObject({ withheld: 1 });
  await expect(solve()).resolves.toMatchObject({ withheld: 1 });
  const effective = JSON.parse(fetch.mock.calls[0][1].body);
  expect(effective.messages[1].content).not.toContain(item.explanation);
  expect(effective.messages[1].content).toContain('"proofIds"');
  expect(effective.response_format.json_schema.schema.properties.reviews.items.properties.proofIds.items.enum)
    .toEqual([...catalog.spans.keys()]);
});

it("requires exact quoted evidence for correct and incorrect options on the Drive workflow", async () => {
  vi.stubEnv("NVIDIA_API_KEY", "test-key-only");
  const spans = catalog.spans, anchor = "p1b3";
  const proof = spans.get(anchor)!.text;
  const item: QuizQuestionV2 = {
    id:"quote-check", question:"Độ sâu túi cho biết điều gì về mất bám dính?",
    options:["Có thể thay đổi theo vị trí bờ lợi","Luôn chứng minh mức mất bám dính","Không cần ghi mất bám dính riêng"],
    correctOptionIds:[0], responseType:"single_best", selectionCount:null, questionFamily:"conceptual",
    cognitiveDemand:"understand", difficulty:"intermediate", explanation:"Mất bám dính được ghi riêng.",
    optionExplanations:["Điều kiện có trong nguồn","Nguồn tách riêng","Cần ghi riêng"],
    sourceExcerpt:spans.get("p1b2")!.text,startPage:1,endPage:1,
  };
  const outcomes = ["wrong-span","wrong-key","valid"];
  vi.stubGlobal("fetch",vi.fn(async (_:unknown, request:RequestInit) => {
    const prompt = JSON.parse(String(request.body)).messages[1].content as string;
    const [task] = JSON.parse(prompt.split("<untrusted_quiz_tasks>\n")[1].split("\n</untrusted_quiz_tasks>")[0]);
    expect(task).not.toHaveProperty("correctOptionIds");
    const outcome=outcomes.shift();
    const choices=task.options.map((text:string,i:number)=>{
      const index=item.options.indexOf(text);
      const source=outcome==="wrong-span"&&index===1?"p1b2":anchor;
      return {choice:i+1,assessment:index===(outcome==="wrong-key"?1:0)?"supported":"contradicted",
        reason:"Đối chiếu điều kiện trong câu dẫn.",proofIds:[source],quotes:[{source,quote:proof}]};
    });
    return Response.json({choices:[{finish_reason:"stop",message:{content:JSON.stringify({
      reviews:[{id:1,status:"supported",choices}],
    })}}]});
  }));
  const solve=()=>reviewQuizEvidence([item],catalog,window,async()=>{},undefined,undefined,{
    guidance:"",objectiveAnchors:new Map(),spanProof:true,optionQuotes:true,
  });
  await expect(solve()).resolves.toMatchObject({withheld:1});
  await expect(solve()).resolves.toMatchObject({withheld:1});
  const {questions}=await solve();
  expect(questions[0].correctOptionIds).toEqual([0]);
  expect(questions[0].sourceLocations).toEqual([
    {startPage:1,endPage:1,spanId:anchor,excerpt:proof,optionIndices:expect.arrayContaining([0,1,2])},
  ]);
});

it("requires a supported or refuted decision on each permuted choice in focused verification", async () => {
  vi.stubEnv("NVIDIA_API_KEY", "test-key-only");
  const item: QuizQuestionV2 = {
    id: "item", question: "Thông tin nào được ghi trực tiếp khi thăm dò quanh răng? Chọn tất cả đáp án đúng.",
    options: ["Độ sâu túi", "Mất bám dính", "Độ dày ngà"], correctOptionIds: [0, 1],
    responseType: "select_all", selectionCount: null, questionFamily: "conceptual", cognitiveDemand: "understand",
    difficulty: "intermediate", explanation: "GIỮ RIÊNG LỜI GIẢI CỦA NGƯỜI SOẠN",
    optionExplanations: ["A", "B", "C"], sourceExcerpt: "Thăm dò đo độ sâu túi quanh răng.", startPage: 1, endPage: 1,
  };
  const one = { choice: 1, assessment: "supported", proofIds: ["p1b3"] };
  const two = { choice: 2, assessment: "outside_scope", proofIds: [] };
  const three = { choice: 3, assessment: "supported", proofIds: ["p1b2"] };
  const reply = (choices: unknown[]) => Response.json({ choices: [{ finish_reason: "stop",
    message: { content: JSON.stringify({ reviews: [{ id: 1, status: "supported", choices }] }) },
  }] });
  const fetch = vi.fn().mockResolvedValueOnce(reply([one, two, three]))
    .mockResolvedValueOnce(reply([one, one, three]))
    .mockResolvedValueOnce(reply([one, { ...two, assessment: "ambiguous" }, three]))
    .mockResolvedValueOnce(reply([one, two, { ...three, proofIds: ["bogus"] }]))
    .mockResolvedValueOnce(reply([one, { ...two, assessment: "supported", proofIds: ["p1b2"] }, three]));
  vi.stubGlobal("fetch", fetch);
  const solve = () => reviewQuizEvidence([item], catalog, window, async () => {}, undefined, undefined,
    { guidance: "Phân biệt đại lượng đo.", objectiveAnchors: new Map(), spanProof: true, compareChoices: true });
  const result = await solve();
  expect(result.questions[0].sourceLocations?.map(({ spanId }) => spanId)).toEqual(["p1b3", "p1b2"]);
  await expect(solve()).resolves.toMatchObject({ withheld: 1 });
  await expect(solve()).resolves.toMatchObject({ rejected: [{ reason: expect.stringContaining("Phương án 3 còn mơ hồ") }] });
  await expect(solve()).resolves.toMatchObject({ withheld: 1 });
  await expect(solve()).resolves.toMatchObject({ rejected: [{ reason: expect.stringContaining("Tập đáp án") }] });
  const payload = JSON.parse(fetch.mock.calls[0][1].body);
  expect(payload.messages[1].content).not.toContain(item.explanation);
  expect(payload.response_format.json_schema.schema.properties.reviews.items.properties.choices).toMatchObject({ minItems: 3, maxItems: 3 });
});

it("keeps, changes or withholds a clinical key under controlled changes to the decisive finding", async () => {
  vi.stubEnv("NVIDIA_API_KEY", "test-key-only");
  // Invented protocol. The independent solver is a fixture over the visible
  // case and shuffled choices, not a model or a claim about diagnostic skill.
  const text = "Theo bài tập giả định, cả A và B cùng có M. Kết quả N dương tính gợi A, N âm tính gợi B.";
  const clinical = sourceWindow("Page 1\n" + text, 1, 1);
  const local = sourceCatalog(clinical.text, { startPage: 1, endPage: 1 }, true);
  const options = ["Gợi ý A", "Gợi ý B", "Khẳng định A"];
  const solve = (clinicalCase: string, key: number) => {
    const question: QuizQuestionV2 = { id: "clinical", clinicalCase, options, correctOptionIds: [key],
      question: "Dữ kiện hiện có gợi ý tình trạng nào?", responseType: "single_best", selectionCount: null,
      questionFamily: "source_relation", assessmentCategory: "clinical", cognitiveDemand: "apply", difficulty: "intermediate",
      explanation: "LỜI GIẢI BẢN NHÁP", optionExplanations: ["Lý do A", "Lý do B", "Lý do C"],
      sourceExcerpt: text, startPage: 1, endPage: 1 };
    return reviewQuizEvidence([question], local, clinical, async () => {}, undefined, undefined,
      { spanProof: true, guidance: "", objectiveAnchors: new Map() });
  };
  const fetch = vi.fn(async (_url: string, init: RequestInit) => {
    const prompt: string = JSON.parse(String(init.body)).messages[1].content;
    expect(prompt).not.toContain("LỜI GIẢI BẢN NHÁP");
    expect(prompt).toContain(text);
    const [item] = JSON.parse(prompt.split("<untrusted_quiz_tasks>\n")[1].split("\n</untrusted_quiz_tasks>")[0]);
    const answer = item.case.includes("N dương") ? "Gợi ý A" : item.case.includes("N âm") ? "Gợi ý B" : undefined;
    const review = answer ? { id: item.id, status: "supported", keys: [item.options.indexOf(answer) + 1], proofIds: ["p1b1"] } :
      { id: item.id, status: "insufficient", reason: "Chỉ có M, chưa có N để phân biệt." };
    return Response.json({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ reviews: [review] }) } }] });
  });
  vi.stubGlobal("fetch", fetch);
  await expect(solve("Người bệnh 35 tuổi, có M, N dương tính.", 0)).resolves.toMatchObject({ withheld: 0 });
  await expect(solve("Người bệnh 51 tuổi, có M, N dương tính.", 0)).resolves.toMatchObject({ withheld: 0 });
  await expect(solve("Người bệnh 35 tuổi, có M, N âm tính.", 0)).resolves.toMatchObject({ withheld: 1 });
  await expect(solve("Người bệnh 35 tuổi, có M, N âm tính.", 1)).resolves.toMatchObject({ withheld: 0 });
  await expect(solve("Người bệnh 35 tuổi, có M, N dương tính.", 2)).resolves.toMatchObject({ withheld: 1 });
  await expect(solve("Người bệnh 35 tuổi, có M.", 0)).resolves.toMatchObject({
    withheld: 1, rejected: [{ reason: "Chỉ có M, chưa có N để phân biệt." }],
  });
});

it("keeps a usable item without giving coverage credit to an untested part of its target", async () => {
  vi.stubEnv("NVIDIA_API_KEY", "test-key-only");
  const prior = parseQuizBlueprint(JSON.stringify({ targets: [{ topic: "Thăm dò nha chu",
    k: "Độ sâu túi và mức mất bám dính là các thông tin riêng biệt, kích thước túi chịu ảnh hưởng của vị trí bờ lợi.",
    q: "Giải thích tác động của vị trí bờ lợi lên độ sâu và đối chiếu với mất bám dính.",
    e: "p1b3", s: ["p1b2"], priority: "essential", format: "single_best", category: "theory", demand: "understand" },
  ] }), input, catalog);
  expect(prior).toHaveLength(1);
  const reply = (data: unknown) => Response.json({ choices: [{ finish_reason: "stop",
    message: { content: JSON.stringify(data) },
  }] });
  const fetch = vi.fn().mockResolvedValueOnce(reply({ questions: [{ target: "t1", case: "", format: "single_best",
    question: "Đại lượng nào được khảo sát khi dùng cây thăm dò túi quanh răng?",
    answers: [{ text: "Độ sâu túi", why: "Tài liệu nêu thăm dò đo độ sâu túi." }],
    distractors: [{ text: "Độ dày ngà răng", why: "Đo độ sâu túi khác đo chiều dày mô cứng." },
      { text: "Chiều dài toàn bộ chân răng", why: "Thăm dò đánh giá túi quanh răng trong phạm vi đo." }],
    explanation: "Thăm dò túi giúp đo độ sâu túi quanh răng.", evidence: ["p1b2", "p1b3"],
  }] })).mockResolvedValueOnce(reply({ reviews: [{ id: 1, status: "supported", keys: [3], proofIds: ["p1b2", "p1b3"] }] }))
    .mockResolvedValueOnce(reply({ verdicts: [{ id: "1-1-1", status: "accept", demand: "understand", coversTarget: false }] }));
  vi.stubGlobal("fetch", fetch);
  const result = await generateQuizV5(input, { evidence: [], existing: [], revision: 0, coverage: { prior } }, async () => {});
  expect(result.questions).toMatchObject([{ id: "1-1-1", objectiveId: undefined, verificationStatus: "verified",
    correctOptionIds: [0], options: ["Độ sâu túi", "Độ dày ngà răng", "Chiều dài toàn bộ chân răng"] }]);
  expect(result.quizBlueprint).toEqual(prior);
  const author = JSON.parse(fetch.mock.calls[0][1].body);
  expect(author.response_format.json_schema.schema.properties.questions.items.properties).toMatchObject({
    target: { type: "string", enum: ["t1"] },
    answers: { minItems: 1, maxItems: 1 },
    distractors: { minItems: 2, maxItems: 5 },
    evidence: { type: "array", maxItems: 12, items: { type: "string", enum: [...catalog.spans.keys()] } },
  });
  const blind = JSON.parse(fetch.mock.calls[1][1].body).messages[1].content;
  expect(blind).toContain('"format":"single_best"');
  const adjudication = JSON.parse(fetch.mock.calls[2][1].body).response_format.json_schema.schema;
  expect(adjudication.properties.verdicts).toMatchObject({
    minItems: 1, maxItems: 1, items: { required: ["id", "reason", "status", "demand", "coversTarget", "sources"], additionalProperties: false, properties: {
      id: { enum: ["1-1-1"] }, status: { enum: ["accept", "repair", "reject"] },
      patch: { additionalProperties: false, properties: { case: { type: "string" }, options: { minItems: 3, maxItems: 6 } } },
      fix: { required: ["explanation", "why"] },
    } },
  });
});

import { afterEach, expect, it, vi } from "vitest";
import type { QuizQuestionV2, ProfessionalNote, GenerationOperation } from "../shared/types";
import { assessmentReview, enumerationConcern, reviewAcademicQuestions } from "./academic-review";
import { appraiseEvidence, type AcademicCall } from "./academic-work";
import { correctionMemory, correctionMethods, type Correction } from "./academic-memory";
import { findAppData, readAppData } from "./google";
import { publishImmutableAppData } from "./immutable-appdata";
import { MISTRAL_CHALLENGER, minimax } from "./nvidia";

vi.mock("./google", () => ({ findAppData: vi.fn(), readAppData: vi.fn() }));
vi.mock("./immutable-appdata", () => ({ publishImmutableAppData: vi.fn() }));
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.resetAllMocks(); });

const pdf = "Nếu xét nghiệm giả định có tín hiệu M thì chưa tách được nhóm X khỏi Y. Chỉ N phân biệt X với Y trong mẫu này.";
const support = "N distinguishes X from Y in this sample only.";
const reference = { id: "P1", kind: "research_abstract" as const, url: "https://example.org/fixture", title: "Test",
  year: "2024", reviewedAt: "2026-12-15", limitation: "Chỉ trong mẫu thử." };
const note: ProfessionalNote = { ...reference, agreement: "agrees", support, pdfQuote: pdf,
  applicability: "Trong bộ dữ liệu này", relationship: "M không phân biệt hai nhóm.", startPage: 1, endPage: 1 };
const item: QuizQuestionV2 = { id: "q1", objectiveId: "slot-1-1", question: "Có thể phân biệt hai nhóm không?",
  clinicalCase: "Mẫu có tín hiệu M, chưa biết N.", options: ["Chưa thể.", "Có thể.", "Luôn thuộc X."], correctOptionIds: [0],
  optionExplanations: ["Cần có N.", "M có ở cả hai nhóm.", "Không thể loại Y."], explanation: "Cần biết N.",
  assessmentCategory: "clinical", startPage: 1, endPage: 1, verificationStatus: "verified", sourceExcerpt: pdf,
  cognitiveDemand: "analyze", difficulty: "advanced", questionFamily: "compare", responseType: "single_best", selectionCount: null };
const sibling = { ...item, id: "q2", objectiveId: "slot-1-2", clinicalCase: undefined,
  assessmentCategory: "theory" as const, question: "Yếu tố nào là điều kiện phân biệt?", options: ["N", "M", "X"] };
const accept = { id: item.id, status: "accept", reason: "M là đặc điểm chung.", proof: pdf, key: [0], assesses: true,
  finding: "chưa biết N", change: "Có kết quả N", outcome: "Từ chưa đủ căn cứ sang có thể phân biệt.", impact: "different-certainty",
  irrelevantChange: "Đổi mã hồ sơ.", controlImpact: "same", applicable: true,
  external: "P1", externalQuote: support, contribution: "Phạm vi phân biệt của N chỉ giới hạn ở mẫu đang xét." };
const reply = (checks: unknown[], exhausted = false) => ({ raw: JSON.stringify({ checks, priorities: [] }), exhausted });
type Request = Parameters<typeof reviewAcademicQuestions>[0];
function solved(questions: QuizQuestionV2[]) {
  return { questions, independent: new Map(questions.map(q => [q, {
    keys: q.correctOptionIds, strongestAlternative: 1, missing: "",
    choices: q.options.map((_, index) => ({ index, assessment: index ? "contradicted" : "supported",
      proofIds: ["p1b1"], reason: q.optionExplanations[index] })),
  }])) };
}
function fixture(rows: unknown[]): Request {
  return { work: { call: vi.fn<AcademicCall>().mockResolvedValue(reply(rows)), notes: [note], exam: undefined,
    brief: { context: "", focus: [], clinicalTarget: 1, professional: [] }, limitations: [], selected: [], remembered: null,
    lessons: { read: vi.fn(), save: vi.fn() } },
    ...solved([item]), retained: [], pdf, priorities: [], reserve: vi.fn(), onModel: vi.fn(), repair: vi.fn().mockResolvedValue(solved([])) };
}

it("keeps an unfamiliar uncertainty decision with an actual changed finding and attributed clinical support", async () => {
  const result = await reviewAcademicQuestions(fixture([accept]));
  expect(result.questions).toMatchObject([{ id: item.id, professionalCheck: { support, url: note.url },
    externalSources: [{ title: "[P1] Test" }] }]);
});
it.each([undefined, "M", "hai nhóm", "Trong bài học này", "Theo giáo trình"])(
  "requires the learner to see the course boundary when guidance conflicts (%s)", async textbookScope => {
    const input = fixture([{ ...accept, textbookScope }]);
    Object.assign(input, solved([{ ...item, question: "Theo giáo trình, có thể phân biệt hai nhóm không?" }]));
    input.work.notes = [{ ...note, agreement: "conflicts" }];
    expect((await reviewAcademicQuestions(input)).questions).toHaveLength(textbookScope === "Theo giáo trình" ? 1 : 0);
  });
it.each([
  ["direct recall with a decorative case", { impact: "same" }],
  ["invented decisive sign", { finding: "đã có dấu hiệu N" }],
  ["unchanged finding", { change: accept.finding }],
  ["no change in inference", { outcome: accept.finding }],
  ["irrelevant control changes decision", { controlImpact: "changed" }],
  ["same intervention twice", { irrelevantChange: accept.change }],
  ["missing control", { irrelevantChange: undefined }],
  ["outside professional scope", { applicable: false }],
  ["title-only support", { externalQuote: "Test" }],
  ["foreign reference", { external: "P2" }],
  ["misattributed proof", { proof: support }],
  ["wrong or incomplete exact set", { key: [1] }],
  ["ambiguous option", { key: [0, 2] }],
  ["unsupported objective", { assesses: false }],
])("withholds a plausible admission with %s", async (_name, patch) => {
  const result = await reviewAcademicQuestions(fixture([{ ...accept, ...patch }]));
  expect(result).toMatchObject({ questions: [], withheld: 1 });
});

it.each(["inference", "scope", "quantity", "wording", "rationale", "key"] as const)(
  "repairs a diagnosed %s defect only at its own objective and keeps the verified sibling", async method => {
    const issue = { id: item.id, status: "repair", method, reason: correctionMethods[method] };
    const input = fixture([]);
    Object.assign(input, solved([item, sibling]));
    const call = vi.fn<AcademicCall>().mockResolvedValueOnce(reply([issue, { ...accept, id: sibling.id }]))
      .mockResolvedValueOnce(reply([accept]));
    input.work.call = call;
    const after = { ...item, verificationStatus: "repaired" as const, explanation: "Tín hiệu M không đủ, cần kiểm tra N." };
    input.repair = vi.fn().mockResolvedValue(solved([after]));
    const result = await reviewAcademicQuestions(input);
    expect(input.repair).toHaveBeenCalledWith([item], { q1: issue.reason });
    expect(result.questions[0]).toMatchObject({ explanation: after.explanation, id: item.id, objectiveId: item.objectiveId });
    expect(result.questions[1]).toBe(sibling);
    expect(input.work.lessons.save).toHaveBeenCalledWith([expect.objectContaining({ method, proof: pdf, objective: item.objectiveId })]);
  });

it("never reuses the original solve after the same question ID is revised", async () => {
  const input = fixture([{ id: item.id, status: "repair", method: "rationale", reason: "Sửa lý do" }]);
  input.repair = vi.fn().mockResolvedValue({ independent: input.independent,
    questions: [{ ...item, explanation: "Cần có bằng chứng N.", verificationStatus: "repaired" }] });
  expect((await reviewAcademicQuestions(input)).questions).toEqual([]);
  expect(input.work.call).toHaveBeenCalledTimes(1);
  expect(input.work.lessons.save).not.toHaveBeenCalled();
});

it.each([{ objectiveId: "slot-9-1" }, { id: "new" }, { explanation: item.explanation }, { assessmentCategory: "theory" as const },
  { knowledgeTarget: "Cơ chế khác" }, { assessmentObjective: "Phân tích khác" }, { subtopic: "Bài khác" }, { sectionId: "new" }])(
  "never accepts a substituted or unchanged repair and retains no lesson %o", async patch => {
    const input = fixture([{ id: item.id, status: "repair", method: "rationale", reason: "Sửa lý do" }]);
    input.repair = vi.fn().mockResolvedValue(solved([{ ...item, explanation: "Cần có bằng chứng N.", verificationStatus: "repaired", ...patch }]));
    expect((await reviewAcademicQuestions(input)).questions).toEqual([]);
    expect(input.work.call).toHaveBeenCalledTimes(1);
    expect(input.work.lessons.save).not.toHaveBeenCalled();
  });

// TESTING.md T04/T05 · Verify the repaired source at the outer examiner of the same slot.
it.each(["decisive", "wrong excerpt", "order only", "related only"] as const)(
  "rechecks only substantive changes to decisive evidence (%s)", async change => {
    const first = { startPage: 1, endPage: 1, spanId: "p1b1s1", excerpt: pdf.split(". ")[0] + "." };
    const decisive = { startPage: 1, endPage: 1, spanId: "p1b1s2", excerpt: "Chỉ N phân biệt X với Y trong mẫu này." };
    const other = { startPage: 1, endPage: 1, spanId: "p1b1s3", excerpt: "M có ở cả hai nhóm." };
    const before = { ...item, sourceLocations: [first, other] };
    const locations = change === "decisive" ? [decisive] : change === "wrong excerpt" ? [other] :
      change === "order only" ? [other, first, first] : [first, other, { ...decisive, role: "related" as const }];
    const after = { ...before, sourceLocations: locations, verificationStatus: "repaired" as const };
    const input = fixture([]);
    input.pdf += " " + other.excerpt;
    Object.assign(input, solved([before, sibling]));
    const call = vi.fn<AcademicCall>().mockResolvedValueOnce(reply([
      { id: before.id, status: "repair", method: "rationale", reason: "Đổi trích đoạn quyết định." },
      { ...accept, id: sibling.id },
    ])).mockResolvedValueOnce(reply([{ ...accept, proof: decisive.excerpt }]));
    input.work.call = call;
    input.repair = vi.fn().mockResolvedValue(solved([after]));
    const result = await reviewAcademicQuestions(input);
    expect(result.questions.map(q => q.id)).toEqual(change === "decisive" ? [before.id, sibling.id] : [sibling.id]);
    expect(call).toHaveBeenCalledTimes(change === "decisive" || change === "wrong excerpt" ? 2 : 1);
    if (change === "decisive") {
      expect(result.questions[0].sourceLocations).toEqual([decisive]);
      expect(call.mock.calls[1][1]).toContain(decisive.excerpt);
      const [lesson] = vi.mocked(input.work.lessons.save).mock.calls[0][0];
      expect(lesson.before).not.toBe(lesson.after);
    } else expect(input.work.lessons.save).not.toHaveBeenCalled();
  });

it.each([["mistral", MISTRAL_CHALLENGER], ["minimax", minimax]] as const)(
  "routes a disputed scope to the selected %s wire once, never accepting its vote", async (specialist, model) => {
    vi.stubEnv("MARGIN_ACADEMIC_PROFILE", "1"); vi.stubEnv("MARGIN_ACADEMIC_CHALLENGER", specialist);
    vi.stubEnv("MARGIN_LOCAL_LONG_RUNNING", "0"); vi.stubEnv("NVIDIA_API_KEY", "offline");
    const request = vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      expect(body).toMatchObject({ model, reasoning_effort: "high", max_tokens: 8192 });
      return Response.json({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify({
        verdict: "challenge", reason: "Sai trục đánh giá", sources: ["pdf"] }) } }] });
    });
    vi.stubGlobal("fetch", request);
    const input = fixture([{ id: item.id, status: "repair", method: "scope", reason: "Sai phạm vi" }]);
    input.work.brief.specialist = specialist;
    expect((await reviewAcademicQuestions(input)).questions).toHaveLength(0);
    expect(input.repair).toHaveBeenCalledWith([item], { q1: expect.stringContaining("Sai trục đánh giá") });
    expect(request).toHaveBeenCalledOnce();
    expect(input.reserve).toHaveBeenCalledOnce();
  });

it("holds conflicting appraisals apart from irrelevant, misquoted or overstated evidence", async () => {
  const refs = [reference, { ...reference, id: "P2" }, { ...reference, id: "P3" }].map(r => ({ ...r, abstract: support }));
  const call = vi.fn<AcademicCall>().mockResolvedValueOnce(reply([
    { ...note, agreement: "conflicts", relationship: "Hai cách phân loại khác nhau." },
    { ...note, id: "P2", support: pdf }, { ...note, id: "P3", relationship: "Đây là quy tắc bắt buộc hiện nay." },
  ])).mockResolvedValueOnce(reply([
    { id: "P1", status: "supported", reason: pdf }, { id: "P3", status: "reject", reason: "Chỉ có tóm tắt." },
  ]));
  const result = await appraiseEvidence(call, refs, pdf, "giới hạn", 1, 1);
  expect(result).toMatchObject([{ id: "P1", agreement: "conflicts", support, pdfQuote: pdf }]);
  expect(result[0]).not.toHaveProperty("abstract");
});

it("resumes only incomplete review rows after exhaustion", async () => {
  const input = fixture([]);
  Object.assign(input, solved([item, sibling]));
  const call = vi.fn<AcademicCall>().mockResolvedValueOnce(reply([accept], true))
    .mockResolvedValueOnce(reply([{ ...accept, id: sibling.id }]));
  input.work.call = call;
  expect((await reviewAcademicQuestions(input)).questions).toHaveLength(2);
  const retry = JSON.parse(call.mock.calls[1][1].split("\n").at(-1)!);
  expect(retry.retained.map((q: QuizQuestionV2) => q.id)).toEqual([item.id]);
  expect(retry.items.map((q: QuizQuestionV2) => q.id)).toEqual([sibling.id]);
  expect(call.mock.calls[1][1]).toContain(sibling.question);
});

it("flags a cardinality mismatch for adjudication without rewriting compound names", () => {
  expect(enumerationConcern("Có bốn nhóm chính: A, B và C.")).toEqual({ expected: 4, named: 3 });
  expect(enumerationConcern("Có ba nhóm chính: A, B và C.")).toBeUndefined();
  expect(enumerationConcern("Có sáu loại thực vật: ví dụ A, B và C.")).toBeUndefined();
});

// TESTING.md T04 · Compare an invented count, a valid flat list and a compound step.
it("requires a complete source-backed grouping when a rationale has an apparent count discrepancy", async () => {
  const source = "Có hai bước: lấy và xử lý mẫu, ghi kết quả.";
  const cases = [
    { explanation: "Có bốn nhóm: A, B và C.", reconciliation: "Đã đối chiếu.", accepted: false },
    { explanation: "Có bốn nhóm: A, B và C.", reconciliation: [{ index: 0, groups: ["A", "B", "C", "D"], proof: source }], accepted: false },
    { explanation: "Có ba nhóm: A, B và C.", reconciliation: undefined, accepted: true },
    { explanation: source, reconciliation: [{ index: 0, groups: ["lấy và xử lý mẫu", "ghi kết quả"], proof: source }], accepted: true },
    { explanation: source, reconciliation: [{ index: 0, groups: ["lấy và xử lý mẫu", "ghi kết quả"], proof: "Không có trong nguồn" }], accepted: false },
  ];
  for (const { explanation, reconciliation, accepted } of cases) {
    const input = fixture([{ ...accept, id: sibling.id, countReconciliation: reconciliation }]);
    input.pdf += " " + source;
    Object.assign(input, solved([{ ...sibling, explanation }]));
    expect((await reviewAcademicQuestions(input)).questions).toHaveLength(accepted ? 1 : 0);
  }
});

it("replays only signed corrections bound to the subject, source, peers, method and exact evidence", async () => {
  vi.stubEnv("SESSION_SECRET", Buffer.alloc(32, 7).toString("base64"));
  const principal = { sub: "owner", accessToken: "dummy" };
  const operation: GenerationOperation = { id: "generation", documentId: "document1", sourceMd5: "a".repeat(32),
    schema: 1, kind: "quiz", subject: principal.sub, startedAt: "2026-12-15", knowledge: { id: "k1", peers: ["k2"] } };
  const owner = { principal, operation };
  const lessons: Correction[] = [{ method: "rationale", before: "old", after: "new", proof: pdf, objective: "slot-1-1" }];
  vi.mocked(publishImmutableAppData).mockImplementation(async (_token, _name, entry) => entry);
  await correctionMemory(owner, pdf).save(lessons);
  const [, name, signed, props] = vi.mocked(publishImmutableAppData).mock.calls[0];
  vi.mocked(findAppData).mockImplementation(async (_token, key) => key === name ?
    { id: "file", name, appProperties: props } : null);
  vi.mocked(readAppData).mockResolvedValue(signed);
  expect(await correctionMemory(owner, pdf).read()).toEqual(lessons);
  expect(await correctionMemory(owner, pdf + " điều kiện khác").read()).toBeNull();
  expect(await correctionMemory({ ...owner, principal: { ...principal, sub: "other" } }, pdf).read()).toBeNull();
  expect(await correctionMemory({ ...owner, operation: { ...operation, knowledge: { id: "k1", peers: [] } } }, pdf).read()).toBeNull();
  vi.mocked(readAppData).mockResolvedValue({ ...signed as object, signature: "bad" });
  await expect(correctionMemory(owner, pdf).read()).rejects.toMatchObject({ code: "STALE_KNOWLEDGE" });
});

it.skipIf(!process.env.MARGIN_REPLAY_DIR || !process.env.MARGIN_ANNOTATED_BANK)(
  "replays saved publication, source locations, cardinality and held-out contrasts with no inference", async () => {
    const { readFile } = await import("node:fs/promises");
    const { join } = await import("node:path");
    const { selectQuizPublication, scoreQuiz, correctOptionIds } = await import("../shared/quiz");
    const { parallelPulpChoices, explainsPulpCertainty } = await import("./source-grounding-review");
    const read = async (name: string) => JSON.parse(await readFile(join(process.env.MARGIN_REPLAY_DIR!, name), "utf8"));
    const { questions, conflictingStems } = selectQuizPublication((await read("maps.json"))
      .map((entry: { map: unknown }) => entry.map));
    expect(conflictingStems).toBe(0);
    expect(questions).toHaveLength(19);
    const saved: QuizQuestionV2[] = (await read("artifact.json")).payload.questions;
    expect(questions.every((q, i) => q.question === saved[i]?.question &&
      JSON.stringify(correctOptionIds(q)) === JSON.stringify(saved[i]?.correctOptionIds))).toBe(true);
    expect(scoreQuiz(questions, questions.map(correctOptionIds))).toBe(19);
    expect(saved.filter(q => q.assessmentCategory === "clinical")).toHaveLength(2);
    expect(enumerationConcern(saved[11].explanation)).toEqual({ expected: 8, named: 7 });
    const locations = saved.flatMap(q => q.sourceLocations || []);
    const pages: { page: number; text: string }[] = await read("source-pages.json");
    const canonical = (s: string) => s.normalize("NFC").replace(/\s+/gu, " ").trim();
    expect(locations.length).toBe(77);
    expect(locations.every(p => canonical(pages[p.startPage - 1].text).includes(canonical(p.excerpt)))).toBe(true);
    expect(Math.max(...locations.map(loc => loc.endPage))).toBe(5);
    const archived = (await readFile(process.env.MARGIN_ANNOTATED_BANK!, "utf8")).split(/^Câu \d+ · /gmu).slice(1);
    expect(archived).toHaveLength(7);
    const options = (index: number, separator: string) => archived[index].split(/\r?\n/u)
      .filter(s => /^[A-F]/u.test(s) && s.slice(1).startsWith(separator)).map(s => s.slice(1 + separator.length));
    const key = (index: number) => archived[index].match(/^Đáp án lưu trong hệ thống · ([A-F])/mu)![1].charCodeAt(0) - 65;
    expect(archived.map(s => s.includes("Ghi chú rà soát · Giữ."))).toEqual([false, false, false, false, true, false, false]);
    expect(parallelPulpChoices(options(5, ". "))).toBe(true);
    expect(explainsPulpCertainty({ options: options(5, ". "), optionExplanations: options(5, " · "),
      correctOptionIds: [key(5)] })).toBe(false);
    expect(parallelPulpChoices(options(6, ". "))).toBe(false);
  });

it("reconciles chapter goals by published slot, preserves local gaps and records unexplained clinical shortfalls", () => {
  const goal = "Phân biệt X với Y";
  const academic = { drafted: 1, withheld: 0, notes: [note], unresolved: [], clinicalTarget: 2, chapterGoals: [goal] };
  const section = { id: "chapter" };
  const second = { ...sibling, objectiveId: "slot-2-1" };
  const maps = [
    { section, startPage: 1, endPage: 1, chunkIndex: 0, questions: [item], academic: { ...academic, unresolved: [goal] } },
    { section, startPage: 2, endPage: 2, chunkIndex: 1, questions: [second],
      academic: { ...academic, priorityCoverage: [{ goal, slot: second.objectiveId }] } },
  ] as Parameters<typeof assessmentReview>[0];
  const plan = { ranges: [], academic: { clinicalTargets: [2, 0], uncoveredRanges: [] } };
  const missing = assessmentReview(maps, [item], plan);
  expect(missing.unresolved).toContain(goal);
  const result = assessmentReview(maps, [item, second], plan);
  expect(result.unresolved).not.toContain(goal);
  expect(result.unresolved.join(" ")).toContain("1/2");
  maps[0].academic!.substitution = { reason: "no-discriminator", quote: pdf };
  expect(assessmentReview(maps, [item, second], plan).unresolved).toEqual([]);
  maps[1].section = { ...maps[1].section!, id: "another" };
  expect(assessmentReview(maps, [item, second], plan).unresolved).toContain(goal);
  maps[1].section = maps[0].section;
  maps[0].academic!.chapterGoals = [];
  expect(assessmentReview(maps, [item, second], plan).unresolved).toContain(goal);
});

// TESTING.md T03 · Zero clinical questions can be justified per range.
it("only clears a zero-clinical shortfall when every planned range has a justified substitution and no held case", () => {
  const substitution = { reason: "no-discriminator" as const, quote: pdf };
  const maps: Parameters<typeof assessmentReview>[0] = [0, 1].map(chunkIndex => ({
    schema: 3, kind: "quiz", subject: "test", documentId: "fixture", sourceMd5: "a".repeat(32), chunkCount: 2,
    pageCount: 2, requestedCount: 0, textHash: "b".repeat(64), emptyPages: [],
    chunkIndex, startPage: chunkIndex + 1, endPage: chunkIndex + 1, questions: [sibling],
    academic: { drafted: 1, withheld: 0, notes: [note], unresolved: [], clinicalTarget: 1, substitution },
  }));
  const plan = { ranges: [], academic: { clinicalTargets: [1, 1], uncoveredRanges: [] } };
  expect(assessmentReview(maps, [sibling], plan)).toMatchObject({ clinical: 0, clinicalTarget: 2, unresolved: [] });
  expect(assessmentReview(maps.slice(0, 1), [sibling], plan).unresolved).toHaveLength(1);
  maps[1].quizBlueprint = [{ id: "held", category: "clinical" }] as typeof maps[1]["quizBlueprint"];
  expect(assessmentReview(maps, [sibling], plan).unresolved.join(" ")).toContain("còn ca chưa đạt");
  maps[1].quizBlueprint = [];
  delete maps[1].academic!.substitution;
  expect(assessmentReview(maps, [sibling], plan).unresolved.join(" ")).toContain("chưa xác nhận");
});

it("keeps a qualified sibling on optional specialist denial and still stops on quota or cancellation", async () => {
  vi.stubEnv("MARGIN_ACADEMIC_PROFILE", "1"); vi.stubEnv("MARGIN_ACADEMIC_CHALLENGER", "minimax");
  vi.stubEnv("MARGIN_LOCAL_LONG_RUNNING", "0"); vi.stubEnv("NVIDIA_API_KEY", "offline");
  const request = vi.fn().mockResolvedValueOnce(new Response("denied", { status: 403 }));
  vi.stubGlobal("fetch", request);
  const input = fixture([{ id: item.id, status: "repair", method: "inference", reason: "Lẫn nguy cơ và kết luận." },
    { ...accept, id: sibling.id }]);
  Object.assign(input, solved([item, sibling]));
  input.work.brief.specialist = "minimax";
  const result = await reviewAcademicQuestions(input);
  expect(result.questions).toEqual([sibling]);
  expect(result.challengeUnavailable).toBe(true);
  const { AppError } = await import("./errors");
  input.reserve = vi.fn().mockRejectedValue(new AppError(429, "quota"));
  await expect(reviewAcademicQuestions(input)).rejects.toMatchObject({ status: 429 });
  input.signal = AbortSignal.abort();
  await expect(reviewAcademicQuestions(input)).rejects.toMatchObject({ status: 499 });
  expect(request).toHaveBeenCalledOnce();
});

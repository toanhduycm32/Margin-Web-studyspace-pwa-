import { createHash } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { processChunk, finalize, type ChunkInput } from "./pipeline";
import { getMap, saveMap, saveArtifact, generationOperation } from "./store";
import { signMap, verifyMap } from "./crypto";
import type { QuizAssessmentOpportunity, QuizQuestionV2, SignedMap } from "../shared/types";
import { GenerationContinuation, type CheckpointValue } from "./generation-checkpoints";
import { ASSESSMENT_WORK_VERSION, NEMOTRON_COMPACT_PLAN, NEMOTRON_LEARNING_PLAN, NEMOTRON_PROFESSIONAL_PLAN, NEMOTRON_QUIZ_COVERAGE_PLAN, NEMOTRON_QUIZ_QUALITY_PLAN, NEMOTRON_QUIZ_REPAIR_PLAN, QUIZ_PLAN_REVISION, SUMMARY_WORK_VERSION } from "../shared/limits";
import { NEMOTRON_MODEL } from "./nvidia";
import { prepareSemantic } from "./semantic-understanding";
import { sourceEvidence } from "../shared/source-evidence";
import { sourceCatalog } from "../shared/source-catalog";
import { sourceWindow } from "../shared/source-context";
import { scoreQuiz } from "../shared/quiz";
import { reviewQuizEvidence } from "./quiz-evidence-review";
import { quizAssessmentSkills } from "./quiz-assessment-skills";
import * as quizLearning from "./quiz-learning-v5";
import { BOUNDED_QUIZ_PROFILE } from "../shared/limits";
import { quizBudgetSourceIdentity } from "../shared/quiz-budget";
import { createBoundedQuiz } from "./bounded-quiz";

const checkpointValues = vi.hoisted(() => new Map<string, CheckpointValue>());
const semanticRecords = vi.hoisted(() => new Map<string, { value: unknown; properties: Record<string, string> }>());
vi.mock("./google", () => ({
  findAppData: async (token: string, name: string) => {
    const id = `${token}:${name}`;
    const entry = semanticRecords.get(id);
    return entry ? { id, appProperties: entry.properties } : null;
  },
  readAppData: async (_token: string, key: string) => structuredClone(semanticRecords.get(key)?.value),
  createAppData: async (token: string, name: string, value: unknown, properties: Record<string, string>) => {
    semanticRecords.set(`${token}:${name}`, { value: structuredClone(value), properties });
  },
}));
vi.mock("./checkpoint-store", () => ({ driveCheckpointStore: (_principal: unknown, scope: string) => ({
  read: async (key: string) => checkpointValues.get(`${scope}:${key}`) || null,
  write: async (key: string, value: CheckpointValue) => { checkpointValues.set(`${scope}:${key}`, value); },
}) }));
vi.mock("./store", () => ({
  generationOperation: vi.fn(async () => ({ startedAt: "2026-11-27T01:00:00.000Z" })),
  getDocumentRecord: vi.fn(async () => ({})), checkedPdf: vi.fn(async () => ({ md5Checksum: "a".repeat(32) })),
  getMap: vi.fn(), saveMap: vi.fn(), saveArtifact: vi.fn(),
}));
vi.mock("./ai-admission", () => ({ withAiAdmission: async (_principal: unknown, fn: (reserve: () => Promise<void>) => unknown) => fn(async () => {}) }));
afterEach(() => { semanticRecords.clear(); checkpointValues.clear(); vi.resetAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

function mockDriveMaps() {
  const maps = new Map<string, SignedMap>();
  vi.stubEnv("NVIDIA_API_KEY", "test-key-only");
  vi.stubEnv("SESSION_SECRET", Buffer.alloc(32, 7).toString("base64"));
  vi.mocked(getMap).mockImplementation(async (_token, name) => maps.get(name) || null);
  vi.mocked(saveMap).mockImplementation(async (_token, name, map) => { maps.set(name, structuredClone(map)); });
  return { sub: "alice", accessToken: "alice-token" };
}

const modelReply = (value: unknown, finish = "stop") =>
  Response.json({ choices: [{ finish_reason: finish, message: { content: JSON.stringify(value) } }] });

it("recovers four unscheduled slots across two signed ranges without reauthoring eight accepted questions", async () => {
  const principal = mockDriveMaps();
  const section = { id: "section-1", title: "Đại lượng và phép đo", source: "heading" as const, startPage: 1, endPage: 2 };
  const facts = [["Nhiệt kế", "nhiệt độ"], ["Cân", "khối lượng"], ["Đồng hồ bấm giây", "thời gian"],
    ["Thước cặp", "chiều dài"], ["Ống đong", "thể tích"], ["Lực kế", "lực"],
    ["Vôn kế", "hiệu điện thế"], ["Ampe kế", "cường độ dòng điện"], ["Ôm kế", "điện trở"],
    ["Áp kế", "áp suất"], ["Ẩm kế", "độ ẩm"], ["Tần số kế", "tần số"]];
  const ranges = [1, 2].map((page) => {
    const tasks = facts.slice((page - 1) * 6, page * 6).map(([topic, quantity], i) => ({
      topic, k: `${topic} dùng để đo ${quantity} trong bài thực hành.`, e: `p${page}b${i + 1}`, s: [],
      q: `${topic} được dùng để đo đại lượng nào?`, category: "theory", demand: "remember",
      priority: "essential", format: "single_best", assessment: { applicability: "Trong bài thực hành",
        misconception: "Chọn sai đại lượng đo", demonstration: `Nhận diện phép đo ${quantity}.` },
    }));
    return { tasks, text: `Page ${page}\n` + tasks.map(({ k }) => k).join("\n\n") };
  });
  const seed = { id: "00000000-0000-4000-8000-000000000083", documentId: "bounded-recovery-pdf", sourceMd5: "a".repeat(32) };
  const sealed = createBoundedQuiz(seed, { pageCount: 2, book: false, sections: [section],
    ranges: ranges.map(({ text }, i) => ({ sectionIndex: 0, startPage: i + 1, endPage: i + 1, excluded: false,
      sourceHash: createHash("sha256").update(quizBudgetSourceIdentity(text)).digest("hex"),
      emptyPages: [], educationalSignals: Array.from({ length: 12 }, (_, j) => `r:fixture-${i}-${j}`), clinicalSignals: 0 })) });
  expect(sealed.quizBudget.limits).toEqual([6, 6]);
  vi.mocked(generationOperation).mockResolvedValue({ ...seed, ...sealed, schema: 1, subject: principal.sub,
    kind: "quiz", startedAt: "2026-12-10T01:00:00.000Z", understandingFormat: "source-spans-v1",
    executionPlan: NEMOTRON_QUIZ_COVERAGE_PLAN, quizProfile: BOUNDED_QUIZ_PROFILE });
  const inputs: ChunkInput[] = ranges.map(({ text }, i) => ({ operationId: sealed.id, documentId: seed.documentId,
    sourceMd5: seed.sourceMd5, kind: "quiz", section, startPage: i + 1, endPage: i + 1, text,
    chunkIndex: i, chunkCount: 2, pageCount: 2, requestedCount: 0, emptyPages: [], assessmentWorkVersion: ASSESSMENT_WORK_VERSION }));
  let index = 0, continuation = false;
  const fetch = vi.fn(async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    const { name, schema } = body.response_format.json_schema;
    const prompt: string = body.messages[1].content;
    const data = (tag: string) => JSON.parse(prompt.split(`<${tag}>\n`)[1].split(`\n</${tag}>`)[0]);
    const tasks = ranges[index].tasks.slice(continuation ? 4 : 0, continuation ? 6 : 4);
    if (name === "quiz_assessment_blueprint") {
      expect(schema.properties.targets.maxItems).toBe(continuation ? 2 : 6);
      expect(schema.properties.targets.items.required).toContain("assessment");
      if (continuation) expect(data("untrusted_existing_tasks")).toHaveLength(4);
      return modelReply({ targets: tasks });
    }
    if (name === "quiz_authored_items") {
      const assignments = data("untrusted_quiz_blueprint");
      expect(assignments).toMatchObject(tasks.map(({ e, assessment }) => ({ e, assessment })));
      return modelReply({ questions: tasks.map(({ e, k, q }, i) => ({ target: assignments[i].ref,
        question: q, case: "", format: "single_best", evidence: [e], explanation: k,
        answers: [{ text: facts[index * 6 + (continuation ? 4 : 0) + i][1], why: k }],
        distractors: [{ text: "Từ thông", why: "Từ thông là một đại lượng khác với phép đo này." },
          { text: "Góc quay", why: "Góc quay thuộc phép đo khác." }] })) });
    }
    if (name === "quiz_evidence_verdicts") {
      expect(prompt).not.toContain("demonstration");
      return modelReply({ reviews: tasks.map(({ e }, i) => ({ id: i + 1, status: "supported",
        proofIds: [e], keys: [3 - (i % 3)] })) });
    }
    if (name === "quiz_item_verdicts") {
      const rows = data("untrusted_quiz_review");
      expect(rows).toHaveLength(tasks.length);
      return modelReply({ verdicts: tasks.map(({ e, k, assessment }, i) => {
        expect(rows[i].claimSources).toEqual([e]);
        expect(rows[i].task.assessment).toEqual(assessment);
        return { id: rows[i].id, status: "accept", demand: "remember", coversTarget: true, sources: [e],
          reason: "Phân biệt đúng đại lượng đo.", claims: rows[i].claimFields.map(({ field, distractor }:
            { field: string; distractor?: number }) => ({ field, sourceIds: [e], quote: k,
            status: distractor === undefined ? "supported" : "distinguishes" })) };
      }) });
    }
    throw new Error(`Unexpected mock request ${name}`);
  });
  vi.stubGlobal("fetch", fetch);
  const resumeId = "00000000-0000-4000-8000-000000000084";
  const request = async (range: number, resume: boolean) => {
    index = range;
    continuation = resume;
    for (let call = 0; call < 4; call++) {
      try {
        const saved = await processChunk(principal, { ...inputs[index], ...(resume ? { resumeId } : {}) });
        if ("pending" in saved) throw new Error("Unexpected pending result");
        expect(verifyMap(saved.map, saved.signature)).toBe(true);
        return saved;
      } catch (error) {
        if (!(error instanceof GenerationContinuation)) throw error;
      }
    }
    throw new Error("Unexpected number of inference stages");
  };
  const partial = [await request(0, false), await request(1, false)];
  for (const { map } of partial) {
    expect(map.questions).toHaveLength(4);
    expect(map.quizBlueprint).toHaveLength(4);
    expect(map.retryWork).toEqual(["quiz-blueprint"]);
  }
  await finalize(principal, { ...inputs[0], maps: partial });
  expect(vi.mocked(saveArtifact).mock.lastCall?.[1]).toMatchObject({ completion: "partial", resumable: true,
    educationalCoverage: { planned: 8, covered: 8, budget: { allocated: 12, openSlots: 4, unscheduledSlots: 4 } } });
  // Recreate the old failure state for one range. Even though the signed map
  // had no retryWork, the budget proves the two unplanned slots are genuine.
  const previous = { ...partial[0].map, retryWork: [] };
  await saveMap(principal.accessToken, vi.mocked(saveMap).mock.calls[0][1], { map: previous, signature: signMap(previous) });
  const complete = [await request(0, true), await request(1, true)];
  expect(fetch).toHaveBeenCalledTimes(16);
  for (const [i, { map }] of complete.entries()) {
    expect(map.questions?.slice(0, 4)).toEqual(partial[i].map.questions);
    expect(map.quizBlueprint?.slice(0, 4)).toEqual(partial[i].map.quizBlueprint);
    expect(map.retryWork).toEqual([]);
    expect(map.segmentStatus).toBeUndefined();
    expect(map.quizBlueprint?.map((task) => task.id)).toEqual(Array.from({ length: 6 }, (_, j) => `slot-${i + 1}-${j + 1}`));
    expect(await request(i, true)).toEqual(complete[i]);
  }
  await finalize(principal, { ...inputs[0], maps: complete });
  expect(vi.mocked(saveArtifact).mock.lastCall?.[1]).toMatchObject({ completion: "complete",
    educationalCoverage: { planned: 12, covered: 12, budget: { allocated: 12, openSlots: 0, unscheduledSlots: 0 } } });
  expect(fetch).toHaveBeenCalledTimes(16);
});

it.each([
  { kind: "summary", recover: false, missing: false, plan: NEMOTRON_LEARNING_PLAN, difficult: false },
  { kind: "quiz", recover: false, missing: false, plan: NEMOTRON_LEARNING_PLAN, difficult: false },
  { kind: "quiz", recover: true, missing: false, plan: NEMOTRON_LEARNING_PLAN, difficult: false },
  { kind: "quiz", recover: true, missing: true, plan: NEMOTRON_LEARNING_PLAN, difficult: false },
  { kind: "summary", recover: false, missing: false, plan: NEMOTRON_PROFESSIONAL_PLAN, difficult: true },
  { kind: "quiz", recover: false, missing: false, plan: NEMOTRON_COMPACT_PLAN, difficult: true },
  { kind: "summary", recover: false, missing: false, plan: NEMOTRON_PROFESSIONAL_PLAN, difficult: false },
] as const)("publishes a grounded $plan $kind (difficult $difficult, recovery $recover, no initial items $missing)", async ({
  kind, recover, missing, plan, difficult,
}) => {
  const principal = mockDriveMaps();
  const title = difficult ? "Phân biệt bệnh lý tủy và quanh chóp" : "Điều kiện đo mẫu";
  const section = { id: "section-1", title, source: "heading" as const, startPage: 1, endPage: 1 };
  const excerpt = difficult ? "Hỏi bệnh sử của bệnh nhân và thử lạnh để đánh giá đáp ứng của tủy răng." :
    "Chỉ đo mẫu A sau khi thiết bị đã được hiệu chuẩn.";
  const explanation = difficult ? "Thử lạnh đánh giá đáp ứng của tủy răng." :
    "Thiết bị phải được hiệu chuẩn trước khi đo mẫu A.";
  const continuation = difficult ? "Đau khi gõ có thể liên quan vùng quanh chóp răng và chưa xác lập trạng thái tủy." :
    "Mẫu B dùng quy trình đo độc lập.";
  const input: ChunkInput = { operationId: "00000000-0000-4000-8000-000000000073", documentId: "nemotron-learning-pdf",
    sourceMd5: "a".repeat(32), kind, section, startPage: 1, endPage: 1, text: "Page 1\n" + excerpt + "\n\n" + continuation,
    chunkIndex: 0, chunkCount: 1, pageCount: 1, requestedCount: 0, emptyPages: [],
    ...(kind === "quiz" ? { assessmentWorkVersion: ASSESSMENT_WORK_VERSION } :
      { summaryWorkVersion: SUMMARY_WORK_VERSION, summaryProfile: "medical", wordTarget: 100 }) };
  vi.mocked(generationOperation).mockResolvedValue({ schema: 1, subject: principal.sub, kind,
    id: input.operationId, sourceMd5: input.sourceMd5, documentId: input.documentId,
    startedAt: "2026-12-05T01:00:00.000Z", understandingFormat: "source-spans-v1", executionPlan: plan });
  const draft = difficult ? { question: "Theo p1b1, thử lạnh đánh giá điều gì?",
    explanation: "Đoạn p1b1 nêu vai trò đánh giá đáp ứng tủy.", target: "p1b1", evidence: ["p1b1", "p1b2"],
    options: [{ text: "Đáp ứng của tủy răng", correct: true, why: "Thử lạnh đi cùng bệnh sử để đánh giá tủy." },
      { text: "Mức độ viêm mô quanh chóp", correct: false, why: "Tài liệu phân riêng vùng quanh chóp." },
      { text: "Mức độ mất bám dính", correct: false, why: "Phép thử không đo mô nâng đỡ." }] } :
    { question: "Khi nào có thể đo mẫu A?", explanation, evidence: ["[p1b1–p1b2]"],
      options: [{ text: "Sau hiệu chuẩn", correct: true, why: "Đáp ứng điều kiện đo." },
      { text: "Trước hiệu chuẩn", correct: false, why: "Đảo thứ tự được nêu." },
      { text: "Đo mà bỏ hiệu chuẩn", correct: false, why: "Bỏ điều kiện cần." }] };
  const targets = [{ k: explanation, e: difficult ? "p1b1" : "p1b1-p1b2" }];
  const fetch = vi.fn().mockResolvedValueOnce(modelReply({ targets,
    ...(kind === "quiz" ? { questions: missing ? [] : [draft, { ...draft, evidence: ["p1b1-p7b1"] }] } :
      { blocks: [{ text: difficult ? explanation + " (p1b1, p1b2)" : explanation, sources: ["p1b1", "p1b2"] },
        { text: explanation, sources: ["p7b1"] }] }) },
  recover && !missing ? "length" : "stop"));
  vi.stubGlobal("fetch", fetch);

  const saved = await processChunk(principal, input);
  if ("pending" in saved) throw new Error("Expected accepted source window");
  expect(saved.map.executionPlan).toBe(plan);
  expect(saved.map.segmentStatus).toBe(recover ? "partial" : undefined);
  expect(saved.map.modelsUsed).toEqual([NEMOTRON_MODEL]);
  const groundedQuestions = [{ sourceLocations: [{ spanId: "p1b1", startPage: 1 }, { spanId: "p1b2", startPage: 1 }] }];
  if (kind === "quiz") expect(saved.map.questions).toMatchObject(missing ? [] : groundedQuestions);
  else expect(saved.map.summaryBlocks).toMatchObject([{
    text: explanation, sources: [{ spanId: "p1b1", page: 1 }, { spanId: "p1b2", page: 1 }],
  }]);
  await expect(processChunk(principal, input)).resolves.toEqual(saved);
  expect(fetch).toHaveBeenCalledTimes(1);
  const first = JSON.parse(fetch.mock.calls[0][1].body);
  expect(first).toMatchObject({ model: NEMOTRON_MODEL, reasoning_effort: difficult ? "high" : "none" });
  if (difficult) {
    expect(first.messages[1].content).toContain("Nội nha");
    expect(first.messages[1].content).toContain("dữ kiện còn thiếu");
    if (kind === "quiz") expect(saved.map.questions?.[0]).toMatchObject({
      question: "Theo trang 1, thử lạnh đánh giá điều gì?",
      objectiveId: expect.any(String),
    });
  }
  let publishable = saved;
  if (recover) {
    fetch.mockResolvedValueOnce(modelReply({ targets, questions: missing ? [draft] : [] }));
    const resumed = await processChunk(principal, { ...input, resumeId: "00000000-0000-4000-8000-000000000074" });
    if ("pending" in resumed) throw new Error("Expected accepted repaired window");
    if (missing) expect(resumed.map.questions).toMatchObject(groundedQuestions);
    else expect(resumed.map.questions).toEqual(saved.map.questions);
    expect(resumed.map.segmentStatus).toBeUndefined();
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toMatchObject({ model: NEMOTRON_MODEL,
      ...(missing ? { reasoning_effort: "high", max_tokens: 16_000 } : { reasoning_effort: "none" }) });
    expect(JSON.parse(fetch.mock.calls[1][1].body).messages[1].content).toContain("Đây là lượt bổ sung");
    publishable = resumed;
    expect(fetch).toHaveBeenCalledTimes(2);
  }
  await finalize(principal, { ...input, maps: [publishable] });
  expect(vi.mocked(saveArtifact).mock.calls[0][1]).toMatchObject({ completion: "complete", model: NEMOTRON_MODEL, coveredThroughPage: 1 });
  if (difficult && kind === "quiz") expect(vi.mocked(saveArtifact).mock.calls[0][1]).toMatchObject({
    assessedObjectiveIds: [expect.any(String)],
  });
  await expect(prepareSemantic(principal, { ...input, groupIndex: 0 })).rejects.toMatchObject({ status: 409 });
});

it("blinds Quiz V4 evidence review, keeps distinct targets, and resumes verified siblings without repeating the draft", async () => {
  const principal = mockDriveMaps();
  const section = { id: "section-1", title: "Thí nghiệm trên mẫu", source: "heading" as const, startPage: 1, endPage: 1 };
  const text = "Page 1\nHai mẫu có thể tích khác nhau.\n\nMẫu A có nhiều hạt hơn mẫu B. Mẫu B chỉ được đo sau khi hiệu chuẩn.";
  const input: ChunkInput = { operationId: "00000000-0000-4000-8000-000000000076", documentId: "nemotron-quality-pdf",
    sourceMd5: "a".repeat(32), kind: "quiz", section, startPage: 1, endPage: 1, text,
    chunkIndex: 0, chunkCount: 1, pageCount: 1, requestedCount: 0, emptyPages: [],
    assessmentWorkVersion: ASSESSMENT_WORK_VERSION };
  vi.mocked(generationOperation).mockResolvedValue({ schema: 1, subject: principal.sub, kind: input.kind,
    id: input.operationId, sourceMd5: input.sourceMd5, documentId: input.documentId,
    startedAt: "2026-12-08T01:00:00.000Z", understandingFormat: "source-spans-v1",
    executionPlan: NEMOTRON_QUIZ_QUALITY_PLAN });
  const option = (text: string, correct = false) => ({ text, correct, why: "Giải thích riêng của người soạn" });
  const count = { question: "Mẫu nào có số hạt lớn hơn?", explanation: "Lời giải riêng của người soạn.",
    options: [option("Mẫu A", true), option("Mẫu B"), option("Hai mẫu bằng nhau")],
    evidence: ["p1b1"], target: "t1" };
  const prerequisite = { question: "Cần làm gì trước khi đo mẫu B?", explanation: "Thiết bị phải được hiệu chuẩn.",
    options: [option("Hiệu chuẩn", true), option("Chạy phép đo"), option("Tăng số hạt")],
    evidence: ["p1b2"], target: "t2" };
  const unsupported = { ...count, question: "Mẫu nào có nồng độ hạt cao hơn?", evidence: ["p1b2"] };
  const conflicting = { ...count, question: "Thứ tự số hạt giữa hai mẫu theo PDF là gì?" };
  const targets = [
    { ref: "t1", k: "Mẫu A có nhiều hạt hơn mẫu B", e: "p1b2" },
    { ref: "t2", k: "Chỉ đo mẫu B khi đã hiệu chuẩn", e: "p1b2" },
    { ref: "t3", k: "mệnh đề", e: "p1b1" },
  ];
  const fetch = vi.fn().mockResolvedValueOnce(modelReply({ targets, questions: [count, prerequisite, unsupported,
    conflicting, { ...conflicting, options: [option("Mẫu B", true), option("Hai mẫu bằng nhau"), option("Mẫu A")] }] }))
    .mockResolvedValueOnce(modelReply({ reviews: [
      { id: 1, status: "supported", keys: [3], proof: [{ e: "p1b2", quote: "Mẫu A có nhiều hạt hơn mẫu B" }] },
      { id: 2, status: "supported", keys: [2], proof: [{ e: "p1b2", quote: "chỉ được đo sau khi hiệu chuẩn" }] },
      { id: 3, status: "insufficient" },
    ] }))
    .mockResolvedValueOnce(modelReply({ targets, questions: [] }));
  vi.stubGlobal("fetch", fetch);

  await expect(processChunk(principal, input)).rejects.toBeInstanceOf(GenerationContinuation);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(saveMap).not.toHaveBeenCalled();
  const saved = await processChunk(principal, input);
  if ("pending" in saved) throw new Error("Expected a signed reviewed quiz window");
  expect(saved.map.questions).toMatchObject([
    { question: count.question, sourceLocations: [{ spanId: "p1b2" }] },
    { question: prerequisite.question, objectiveId: expect.any(String), sourceLocations: [{ spanId: "p1b2" }] },
  ]);
  expect(saved.map.questions).toHaveLength(2);
  expect(saved.map.objectives).toHaveLength(2);
  expect(saved.map.segmentStatus).toBe("partial");
  expect(saved.map.planningLimitations?.join(" ")).toContain("1 nhóm câu");
  expect(saved.map.planningLimitations?.join(" ")).toContain("bỏ 1 câu");
  const review = JSON.parse(fetch.mock.calls[1][1].body).messages[1].content;
  expect(review).toContain(unsupported.question);
  expect(review).not.toContain(conflicting.question);
  expect(review).not.toContain("riêng của người soạn");
  expect(review).not.toContain("correctOptionIds");
  await expect(processChunk(principal, input)).resolves.toEqual(saved);
  expect(fetch).toHaveBeenCalledTimes(2);

  const resumed = await processChunk(principal, { ...input, resumeId: "00000000-0000-4000-8000-000000000077" });
  if ("pending" in resumed) throw new Error("Expected a signed recovered quiz window");
  expect(resumed.map.questions).toEqual(saved.map.questions);
  expect(resumed.map.segmentStatus).toBeUndefined();
  expect(fetch).toHaveBeenCalledTimes(3);
  const repair = JSON.parse(fetch.mock.calls[2][1].body).messages[1].content;
  expect(repair).toContain('"key":["Hiệu chuẩn"]');
  expect(repair).toContain('"relation":"Chỉ đo mẫu B khi đã hiệu chuẩn"');
  await finalize(principal, { ...input, maps: [resumed] });
  expect(vi.mocked(saveArtifact).mock.calls[0][1]).toMatchObject({ completion: "complete", coveredThroughPage: 1 });
});

it("continues Quiz V5 through item repair and publishes only independently checked items", async () => {
  const principal = mockDriveMaps();
  const section = { id: "section-1", title: "Bệnh lý tủy", source: "heading" as const, startPage: 1, endPage: 1 };
  const first = "Tủy răng tham gia tạo ngà và cung cấp dinh dưỡng cho ngà.";
  const second = "Viêm tủy không hồi phục có thể gây đau tự phát. Thử lạnh khảo sát đáp ứng cảm giác.";
  const text = "Page 1\n" + first + "\n\n" + second;
  const input: ChunkInput = { operationId: "00000000-0000-4000-8000-000000000081", documentId: "nemotron-quiz-v5-pdf",
    sourceMd5: "a".repeat(32), kind: "quiz", section, startPage: 1, endPage: 1, text,
    chunkIndex: 0, chunkCount: 1, pageCount: 1, requestedCount: 0, emptyPages: [],
    assessmentWorkVersion: ASSESSMENT_WORK_VERSION };
  vi.mocked(generationOperation).mockResolvedValue({ schema: 1, subject: principal.sub, kind: input.kind,
    id: input.operationId, sourceMd5: input.sourceMd5, documentId: input.documentId,
    startedAt: "2026-12-09T01:00:00.000Z", understandingFormat: "source-spans-v1", executionPlan: NEMOTRON_QUIZ_REPAIR_PLAN });
  const catalog = sourceCatalog(text, { startPage: 1, endPage: 1 });
  const firstId = [...catalog.spans.values()].find(({ text }) => text.includes(first))!.id;
  const coldId = [...catalog.spans.values()].find(({ text }) => text.includes("Thử lạnh khảo sát"))!.id;
  const sampleOption = (text: string, correct = false) => ({ text, correct, why: "Lý do riêng của người soạn." });
  const multi = { question: "Chọn tất cả chức năng được nêu của tủy răng.", explanation: "Hai chức năng là tạo ngà và nuôi dưỡng ngà.",
    options: [sampleOption("Tạo ngà", true), sampleOption("Cung cấp dinh dưỡng cho ngà", true), sampleOption("Tạo men")],
    target: "t9", evidence: [firstId], format: "select_all", category: "theory", demand: "remember" };
  const cold = { question: "Thử lạnh khảo sát thông tin gì?", explanation: "Thử lạnh đo lưu lượng máu.",
    options: [sampleOption("Đáp ứng cảm giác", true), sampleOption("Lưu lượng máu"), sampleOption("Độ dày ngà")],
    clinicalCase: "Một người bệnh có đáp ứng khi thử lạnh.",
    target: "t2", topic: "Thử cảm giác tủy", format: "single_best", category: "theory", demand: "understand" };
  const unsupported = { ...cold, question: "Thử lạnh đo lưu lượng máu theo đơn vị nào?" };
  const firstProof = { e: firstId, quote: "tham gia tạo ngà và cung cấp dinh dưỡng cho ngà" };
  const coldProof = { e: coldId, quote: "Thử lạnh khảo sát đáp ứng cảm giác" };
  const fetch = vi.fn().mockResolvedValueOnce(modelReply({
    targets: [{ ref: "t1", k: first, e: firstId }, { ref: "t2", k: "Thử lạnh khảo sát đáp ứng cảm giác.", e: coldId }],
    questions: [multi, cold, unsupported],
  })).mockResolvedValueOnce(modelReply({ reviews: [
    { id: 1, status: "supported", keys: [3, 1], proof: [firstProof] },
    { id: 2, status: "supported", keys: [2], proof: [coldProof] },
    { id: 3, status: "insufficient", reason: "Không có phép đo lưu lượng." },
  ] })).mockResolvedValueOnce(modelReply({ verdicts: [
    { id: "1-1-1", status: "accept" },
    { id: "1-1-2", status: "repair", patch: { target: "t1", explanation: "Thử lạnh khảo sát đáp ứng cảm giác.",
      options: [{ ...cold.options[0], why: "Đây là đáp ứng cảm giác." },
        { ...cold.options[1], why: "Câu hỏi xét cảm giác tủy." },
        { ...cold.options[2], why: "Thử lạnh không định lượng ngà." }] } },
    { id: "1-1-3", status: "accept" },
  ] })).mockResolvedValueOnce(modelReply({ reviews: [{ id: 1, status: "supported", keys: [3], proof: [coldProof] }] }))
    .mockResolvedValueOnce(modelReply({ verdicts: [{ id: "1-1-2", status: "accept" }] }));
  vi.stubGlobal("fetch", fetch);
  for (let call = 1; call <= 4; call++) {
    await expect(processChunk(principal, input)).rejects.toBeInstanceOf(GenerationContinuation);
    expect(fetch).toHaveBeenCalledTimes(call);
    expect(saveMap).not.toHaveBeenCalled();
  }
  const saved = await processChunk(principal, input);
  if ("pending" in saved) throw new Error("Expected signed Quiz V5 map");
  const questions = saved.map.questions!;
  expect(questions).toMatchObject([
    { id: "1-1-1", verificationStatus: "verified", correctOptionIds: [0, 1], responseType: "select_all", objectiveId: undefined },
    { id: "1-1-2", verificationStatus: "repaired", correctOptionIds: [0], explanation: "Thử lạnh khảo sát đáp ứng cảm giác.",
      assessmentCategory: "clinical", clinicalCase: cold.clinicalCase,
      knowledgeTarget: "Thử lạnh khảo sát đáp ứng cảm giác.", optionExplanations: [
        "Đây là đáp ứng cảm giác.", "Câu hỏi xét cảm giác tủy.", "Thử lạnh không định lượng ngà.",
      ] },
  ]);
  expect(saved.map.segmentStatus).toBeUndefined();
  expect(scoreQuiz(questions, [[1, 0], [0]])).toBe(2);
  expect(scoreQuiz(questions, [[0], [0]])).toBe(1);
  const prompt = (index: number) => JSON.parse(fetch.mock.calls[index][1].body).messages[1].content;
  expect(JSON.parse(fetch.mock.calls[0][1].body)).toMatchObject({ reasoning_effort: "high", max_tokens: 22_000 });
  expect(prompt(0)).toContain("tưới máu");
  expect(prompt(0)).toContain('"format":"select_all"');
  expect(prompt(0)).toContain('"category":"clinical"');
  expect(prompt(1)).not.toContain(cold.explanation);
  expect(prompt(3)).toContain(cold.question);
  expect(prompt(3)).not.toContain(multi.question);
  expect(prompt(4)).not.toContain(unsupported.question);
  await expect(processChunk(principal, input)).resolves.toEqual(saved);
  expect(fetch).toHaveBeenCalledTimes(5);
  await finalize(principal, { ...input, maps: [saved] });
  expect(vi.mocked(saveArtifact).mock.calls[0][1]).toMatchObject({ completion: "complete", payload: { questions } });
});

it("keeps an etiologic mention of electrical testing out of clinical reasoning routing", () => {
  const source = "Page 1\nGiải phẫu tủy răng có mạch máu và sợi Aδ có myelin.\n\n" +
    "Yếu tố vật lý của viêm tủy có thể là thử điện với cường độ quá lớn.";
  const skills = quizAssessmentSkills(source);
  expect(skills.clinical).toBe(false);
  expect(skills.ids).toEqual(["grounded-assessment-v1", "pulp-structure-function-v1"]);
});

function coverageStateFixture() {
  const principal = mockDriveMaps();
  const section = { id: "section-1", title: "Đánh giá đáp ứng vùng răng", source: "heading" as const, startPage: 1, endPage: 1 };
  const body = "Thử lạnh khảo sát đáp ứng cảm giác. Đau khi gõ có thể liên quan đến vùng quanh chóp.";
  const input: ChunkInput = { operationId: "00000000-0000-4000-8000-000000000082", documentId: "coverage-state-pdf",
    sourceMd5: "a".repeat(32), kind: "quiz", section, startPage: 1, endPage: 1, text: "Page 1\n" + body,
    chunkIndex: 0, chunkCount: 1, pageCount: 1, requestedCount: 0, emptyPages: [],
    assessmentWorkVersion: ASSESSMENT_WORK_VERSION,
    quizStudyGuide: { objectives: ["So sánh thông tin của các phép khám."], patterns: ["distinguish_findings"] } };
  vi.mocked(generationOperation).mockResolvedValue({ schema: 1, subject: principal.sub, kind: input.kind,
    id: input.operationId, sourceMd5: input.sourceMd5, documentId: input.documentId,
    startedAt: "2026-12-10T01:00:00.000Z", understandingFormat: "source-spans-v1", executionPlan: NEMOTRON_QUIZ_COVERAGE_PLAN });
  const cold = { id: "st-cold", ref: "t1", topic: "Thử lạnh", k: "Thử lạnh khảo sát đáp ứng cảm giác.",
    q: "Giải thích thông tin thu được từ thử lạnh.", e: "p1b1", s: [],
    category: "theory", demand: "understand", priority: "essential" } satisfies QuizAssessmentOpportunity;
  const percussion = { ...cold, id: "st-percuss", ref: "t2", topic: "Thử gõ",
    k: "Đau khi gõ có thể liên quan đến vùng quanh chóp.", q: "Giải thích giới hạn của thử gõ." };
  const first: QuizQuestionV2 = { id: "1-1-1", question: "Thử lạnh cung cấp thông tin nào?",
    explanation: cold.k, options: ["Đáp ứng cảm giác", "Độ dày ngà", "Thể tích tủy"],
    optionExplanations: [cold.k, "Không đo độ dày.", "Không đo thể tích."],
    correctOptionIds: [0], responseType: "single_best", selectionCount: null, questionFamily: "source_relation",
    cognitiveDemand: "understand", difficulty: "intermediate", sourceExcerpt: body, startPage: 1, endPage: 1,
    verificationStatus: "verified", assessmentCategory: "theory", objectiveId: cold.id };
  const second: QuizQuestionV2 = { ...first, id: "1-1-2", question: "Đau khi gõ gợi ý gì?",
    explanation: percussion.k, options: ["Thay đổi vùng quanh chóp", "Độ dày ngà", "Thể tích tủy"], objectiveId: percussion.id };
  const blueprint = [cold, percussion];
  const output = (questions: QuizQuestionV2[], quizBlueprint: QuizAssessmentOpportunity[] = blueprint) =>
    ({ understanding: undefined, questions, quizBlueprint, blocks: [], omitted: 0, recovered: false,
      conflictingStems: 0, reviewWithheld: 0, reviewRebound: 0 }) as Awaited<ReturnType<typeof quizLearning.generateQuizV5>>;
  const request = async (resumeId?: string) => {
    const result = await processChunk(principal, { ...input, resumeId });
    if ("pending" in result) throw new Error("Expected signed V6 coverage state");
    return result;
  };
  const publish = (saved: SignedMap) => finalize(principal, { ...input, maps: [saved] });
  return { input, principal, percussion, first, second, blueprint, output, request, publish };
}

it.each([true, false])("keeps V6 blueprint and accepted siblings through continuation (recover: %s)", async (recover) => {
  const { input, principal, percussion, first, second, blueprint, output, request, publish } = coverageStateFixture();
  const generation = vi.spyOn(quizLearning, "generateQuizV5").mockResolvedValueOnce(output([first]));
  const resumeId = "00000000-0000-4000-8000-000000000083";
  try {
    await expect(processChunk(principal, { ...input,
      quizStudyGuide: { ...input.quizStudyGuide!, rawQuestions: ["Private content outside guide contract"] } as ChunkInput["quizStudyGuide"],
    })).rejects.toMatchObject({ status: 400 });
    expect(generation).not.toHaveBeenCalled();
    const saved = await request();
    expect(saved.map.retryWork).toEqual([`quiz-opportunity:${percussion.id}`]);
    expect(saved.map.quizBlueprint).toEqual(blueprint);
    expect(verifyMap(saved.map, saved.signature)).toBe(true);
    await publish(saved);
    expect(vi.mocked(saveArtifact).mock.lastCall?.[1]).toMatchObject({
      completion: "partial", resumable: true, coveredThroughPage: 1,
      educationalCoverage: { planned: 2, covered: 1, status: "incomplete", remaining: [{ id: percussion.id }] },
    });
    generation.mockResolvedValueOnce(output(recover ? [second] : [], [percussion]));
    let resumed = await request(resumeId);
    expect(resumed.map.quizBlueprint).toEqual(blueprint);
    expect(resumed.map.questions?.[0]).toEqual(saved.map.questions?.[0]);
    expect(generation.mock.calls[1][1]).toMatchObject({ existing: saved.map.questions,
      coverage: { prior: blueprint, guide: input.quizStudyGuide }, revision: 1 });
    expect(await request(resumeId)).toEqual(resumed);
    expect(generation).toHaveBeenCalledTimes(2);
    if (!recover) {
      generation.mockResolvedValueOnce(output([], [percussion]));
      resumed = await request("00000000-0000-4000-8000-000000000084");
      expect(generation).toHaveBeenCalledTimes(3);
      await publish(resumed);
      expect(vi.mocked(saveArtifact).mock.lastCall?.[1]).toMatchObject({ completion: "partial", resumable: true });
      generation.mockResolvedValueOnce(output([], [percussion]));
      resumed = await request("00000000-0000-4000-8000-000000000085");
      expect(generation.mock.calls[3][1]).toMatchObject({ existing: saved.map.questions, revision: 3,
        coverage: { prior: blueprint, focus: percussion.id } });
      expect(await request("00000000-0000-4000-8000-000000000096")).toEqual(resumed);
      expect(generation).toHaveBeenCalledTimes(4);
    }
    await publish(resumed);
    expect(vi.mocked(saveArtifact).mock.lastCall?.[1]).toMatchObject(recover ? {
      completion: "complete", educationalCoverage: { planned: 2, covered: 2, status: "complete", remaining: [] },
    } : {
      completion: "partial", resumable: false, focusedRecoveryUsed: true,
      educationalCoverage: { planned: 2, covered: 1, status: "incomplete", remaining: [{ id: percussion.id }] },
    });
  } finally { generation.mockRestore(); }
});

it("rechecks only a legacy direct-examination gap once after the verifier changed", async () => {
  const { first, second, percussion, blueprint, output, request, publish } = coverageStateFixture();
  const direct = { ...percussion, format: "select_all" as const,
    q: "Khi khám trực tiếp lỗ sâu, những phát hiện nào được mô tả?" };
  const plan = [blueprint[0], direct];
  const generate = vi.spyOn(quizLearning, "generateQuizV5").mockResolvedValueOnce(output([first], plan))
    .mockResolvedValue(output([], plan));
  try {
    const before = await request();
    await request("00000000-0000-4000-8000-000000000091");
    await request("00000000-0000-4000-8000-000000000092");
    const current = await request("00000000-0000-4000-8000-000000000093");
    expect(current.map).toMatchObject({ focusedChoiceReviewVersion: 1, segmentRetry: { revision: 3 } });
    expect(await request("00000000-0000-4000-8000-000000000094")).toEqual(current);
    expect(generate).toHaveBeenCalledTimes(4);
    const read = vi.mocked(getMap).getMockImplementation()!;
    vi.mocked(getMap).mockImplementation(async (token, name) => {
      const saved = await read(token, name);
      if (saved?.map.segmentRetry?.revision !== 3) return saved;
      const { focusedChoiceReviewVersion: _old, ...legacy } = saved.map;
      return { map: legacy, signature: signMap(legacy) };
    });
    generate.mockResolvedValueOnce(output([second], plan));
    const repaired = await request("00000000-0000-4000-8000-000000000095");
    expect(repaired.map).toMatchObject({ focusedChoiceReviewVersion: 1, segmentRetry: { revision: 4 } });
    expect(repaired.map.questions?.[0]).toEqual(before.map.questions?.[0]);
    expect(repaired.map.questions).toHaveLength(2);
    expect(await request("00000000-0000-4000-8000-000000000096")).toEqual(repaired);
    expect(generate).toHaveBeenCalledTimes(5);
    await publish(repaired);
    expect(vi.mocked(saveArtifact).mock.lastCall?.[1]).toMatchObject({ completion: "complete", focusedChoiceReviewVersion: 1 });
  } finally { generate.mockRestore(); }
});

it("admits only requested essential targets in a separate last pass and preserves approved siblings", async () => {
  const { input, principal, first, second, percussion, blueprint, output, request, publish } = coverageStateFixture();
  const another = { ...percussion, id: "st-another", ref: "t3", topic: "Cơ chế" };
  const extra = { ...second, objectiveId: another.id, question: "Dấu hiệu nào giới hạn diễn giải phép thử?" };
  const storedBlueprint = [...blueprint, another, { ...another, id: "optional", ref: "t4", priority: "supporting" as const }];
  const initial = output([first], storedBlueprint);
  const generate = vi.spyOn(quizLearning, "generateQuizV5").mockResolvedValueOnce(initial)
    .mockResolvedValueOnce(output([], storedBlueprint)).mockResolvedValueOnce(output([], storedBlueprint))
    .mockRejectedValueOnce(new GenerationContinuation())
    .mockResolvedValueOnce(output([second, { ...extra, objectiveId: "optional" }], storedBlueprint))
    .mockResolvedValueOnce(output([extra], storedBlueprint));
  try {
    const original = await request();
    await request("00000000-0000-4000-8000-000000000093");
    await request("00000000-0000-4000-8000-000000000094");
    const resumeId = "00000000-0000-4000-8000-000000000095";
    await expect(processChunk(principal, { ...input, resumeId })).resolves.toMatchObject({ pending: true, focusedTargets: 2 });
    const recovered = await request(resumeId);
    expect(recovered.map.questions?.[0]).toEqual(original.map.questions?.[0]);
    expect(recovered.map.questions?.map((item) => "objectiveId" in item && item.objectiveId)).toEqual([
      first.objectiveId, percussion.id, another.id,
    ]);
    expect(new Set(recovered.map.questions?.map((item) => "id" in item && item.id)).size).toBe(3);
    expect(generate.mock.calls.slice(3).map(([, options]) => options.coverage?.focus)).toEqual([percussion.id, percussion.id, another.id]);
    await publish(recovered);
    expect(vi.mocked(saveArtifact).mock.lastCall?.[1]).toMatchObject({ completion: "complete",
      educationalCoverage: { planned: 4, covered: 3, status: "complete", remaining: [] } });
  } finally { generate.mockRestore(); }
});

it("replaces just the flagged V6 item in an otherwise finished window on continuation", async () => {
  const { first, second, blueprint, output, request } = coverageStateFixture();
  const flawed = { ...second, explanation: `${second.explanation} Khung hiển thị sẽ ghép thành phương án đúng.` };
  const generation = vi.spyOn(quizLearning, "generateQuizV5")
    .mockResolvedValueOnce(output([first, flawed])).mockResolvedValueOnce(output([second], [blueprint[1]]));
  const resumeId = "00000000-0000-4000-8000-000000000083";
  try {
    const old = await request();
    expect(old.map.segmentStatus).toBeUndefined();
    expect(await request()).toEqual(old);
    expect(generation).toHaveBeenCalledTimes(1);
    const fixed = await request(resumeId);
    expect(generation.mock.calls[1][1]).toMatchObject({ existing: old.map.questions?.slice(0, 1), revision: 1 });
    expect(fixed.map.questions).toEqual([old.map.questions?.[0], { ...second, sectionId: "section-1" }]);
    expect(old.map.questions?.[1]).toMatchObject(flawed);
    expect(verifyMap(fixed.map, fixed.signature)).toBe(true);
    expect(await request()).toEqual(fixed);
    expect(await request(resumeId)).toEqual(fixed);
    expect(generation).toHaveBeenCalledTimes(2);
  } finally { generation.mockRestore(); }
});

it("edits the exact signed V6 item even if another item shares its objective", async () => {
  const { first, second, output, request, publish } = coverageStateFixture();
  const proof = [{ spanId: "p1b1", excerpt: second.sourceExcerpt, startPage: 1, endPage: 1 }];
  const flagged = { ...second, sourceLocations: proof,
    explanation: `${second.explanation} Khung hiển thị sẽ ghép thành phương án đúng.` };
  const sibling = { ...first, id: "1-1-3", objectiveId: second.objectiveId,
    question: "Dấu hiệu đau khi gõ cho biết điều gì về vùng quanh chóp?" };
  const patch = { ...second, sourceLocations: proof, verificationStatus: "repaired" as const };
  const generate = vi.spyOn(quizLearning, "generateQuizV5").mockResolvedValueOnce(output([first, flagged, sibling]))
    .mockResolvedValueOnce(output([patch]));
  try {
    const old = await request();
    const resumeId = "00000000-0000-4000-8000-000000000083";
    const updated = await request(resumeId);
    expect(generate).toHaveBeenCalledTimes(2);
    expect(generate.mock.calls[1][1]).toMatchObject({
      existing: [old.map.questions![0], old.map.questions![2]], coverage: { repairItems: [old.map.questions![1]] },
    });
    expect(updated.map.questions).toEqual([
      old.map.questions![0], { ...patch, sectionId: "section-1" }, old.map.questions![2],
    ]);
    expect(await request(resumeId)).toEqual(updated);
    expect(verifyMap(updated.map, updated.signature)).toBe(true);
    expect(old.map.questions![1]).toMatchObject(flagged);
    await publish(updated);
    expect(vi.mocked(saveArtifact).mock.lastCall?.[1]).toMatchObject({ completion: "complete" });
  } finally { generate.mockRestore(); }
});

it("keeps publication partial when targeted review cannot confirm a saved V6 item", async () => {
  const { first, second, output, request, publish } = coverageStateFixture();
  const flagged = { ...second, sourceLocations: [{ spanId: "p1b1", excerpt: second.sourceExcerpt, startPage: 1, endPage: 1 }],
    explanation: `${second.explanation} Khung hiển thị sẽ ghép thành phương án đúng.` };
  const generate = vi.spyOn(quizLearning, "generateQuizV5").mockResolvedValueOnce(output([first, flagged]))
    .mockResolvedValueOnce(output([]));
  try {
    const old = await request();
    const updated = await request("00000000-0000-4000-8000-000000000083");
    expect(updated.map.questions).toEqual([old.map.questions![0]]);
    expect(updated.map.planningLimitations?.join(" ")).toContain("còn 1 câu lỗi cần đánh giá lại");
    await publish(updated);
    expect(vi.mocked(saveArtifact).mock.lastCall?.[1]).toMatchObject({ completion: "partial",
      payload: { questions: [old.map.questions![0]] }, educationalCoverage: { covered: 1, status: "incomplete" } });
    expect(old.map.questions![1]).toMatchObject(flagged);
    expect(generate).toHaveBeenCalledTimes(2);
  } finally { generate.mockRestore(); }
});

it("keeps a completed blueprint partial when a source section still has no task", async () => {
  const { first, second, blueprint, output, request, publish } = coverageStateFixture();
  const management = { ...blueprint[0], id: "st-management", ref: "t3", topic: "Xử trí",
    k: "Tạm dừng tác nhân trong khi xác định nguyên nhân.", q: "Chọn biện pháp xử trí phù hợp." };
  const newItem = { ...first, id: "1-1-3", question: "Biện pháp ban đầu khi gặp tác nhân là gì?", objectiveId: management.id,
    options: ["Tạm dừng tiếp xúc", "Tăng tiếp xúc", "Ghi nhận mà tiếp tục tiếp xúc"] };
  const generation = vi.spyOn(quizLearning, "generateQuizV5")
    .mockResolvedValueOnce({ ...output([first, second]), unplannedManagement: ["2.1.4. Xử trí"] })
    .mockResolvedValueOnce({ ...output([newItem], [management]), unplannedManagement: [] });
  try {
    const saved = await request();
    expect(saved.map.retryWork).toEqual(["quiz-blueprint"]);
    expect(saved.map.planningLimitations?.join(" ")).toContain("2.1.4. Xử trí");
    await publish(saved);
    expect(vi.mocked(saveArtifact).mock.lastCall?.[1]).toMatchObject({ completion: "partial", resumable: true,
      educationalCoverage: { planned: 2, covered: 2, status: "incomplete" } });
    const resumed = await request("00000000-0000-4000-8000-000000000083");
    expect(resumed.map.quizBlueprint).toEqual([...blueprint, management]);
    expect(resumed.map.questions?.slice(0, 2)).toEqual(saved.map.questions);
    await publish(resumed);
    expect(vi.mocked(saveArtifact).mock.lastCall?.[1]).toMatchObject({ completion: "complete",
      educationalCoverage: { planned: 3, covered: 3, status: "complete" } });
  } finally { generation.mockRestore(); }
});

it("credits a reverified V6 task at its original position without appending a copy", async () => {
  const { first, second, blueprint, output, request, publish } = coverageStateFixture();
  const reverified = { ...second, id: "author-id", sourceLocations: [
    { spanId: "p1b1", excerpt: second.sourceExcerpt, startPage: 1, endPage: 1 },
  ] };
  const old = { ...reverified, id: second.id, objectiveId: undefined };
  const generation = vi.spyOn(quizLearning, "generateQuizV5")
    .mockResolvedValueOnce(output([first, old])).mockResolvedValueOnce(output([reverified], [blueprint[1]]));
  try {
    const saved = await request();
    const fixed = await request("00000000-0000-4000-8000-000000000083");
    expect(saved.map.questions?.[1]).toEqual({ ...old, sectionId: "section-1" });
    expect(fixed.map.questions).toEqual([saved.map.questions?.[0], { ...reverified, id: old.id, sectionId: "section-1" }]);
    expect(verifyMap(fixed.map, fixed.signature)).toBe(true);
    await publish(fixed);
    expect(vi.mocked(saveArtifact).mock.lastCall?.[1]).toMatchObject({
      completion: "complete", educationalCoverage: { planned: 2, covered: 2, remaining: [] },
    });
  } finally { generation.mockRestore(); }
});

it("corrects a known Vietnamese rationale typo in a signed V6 revision without another inference", async () => {
  const { first, second, output, request } = coverageStateFixture();
  const typo = { ...second, explanation: "Đánh giá trường hợp sâu lộ tuxley." };
  const generation = vi.spyOn(quizLearning, "generateQuizV5").mockResolvedValueOnce(output([first, typo]));
  const resumeId = "00000000-0000-4000-8000-000000000083";
  try {
    const saved = await request();
    expect(saved.map.segmentStatus).toBeUndefined();
    const fixed = await request(resumeId);
    expect(fixed.map.questions).toEqual([saved.map.questions?.[0],
      { ...saved.map.questions?.[1], explanation: "Đánh giá trường hợp sâu lộ tủy." }]);
    expect(saved.map.questions?.[1]).toMatchObject(typo);
    expect(await request(resumeId)).toEqual(fixed);
    expect(verifyMap(fixed.map, fixed.signature)).toBe(true);
    expect(generation).toHaveBeenCalledTimes(1);
  } finally { generation.mockRestore(); }
});

it("recounts V6 coverage after publication deduplication without offering an empty resume", async () => {
  const { percussion, first, output, request, publish } = coverageStateFixture();
  const duplicate = { ...first, id: "1-1-2", objectiveId: percussion.id };
  const generation = vi.spyOn(quizLearning, "generateQuizV5").mockResolvedValueOnce(output([first, duplicate]));
  try {
    const saved = await request();
    expect(saved.map.segmentStatus).toBeUndefined();
    await publish(saved);
    expect(vi.mocked(saveArtifact).mock.lastCall?.[1]).toMatchObject({
      completion: "partial", resumable: false, educationalCoverage: {
        planned: 2, covered: 1, status: "incomplete", remaining: [{ id: percussion.id }],
      },
      assessedObjectiveIds: [first.objectiveId],
    });
  } finally { generation.mockRestore(); }
});

it("reanchors one exact same-page witness for V5 and withholds an ambiguous witness", async () => {
  mockDriveMaps();
  const source = (third: string) => sourceWindow(
    "Page 1\nChỉ số B được kiểm tra đầu tiên.\n\nChỉ số M tăng sau hiệu chuẩn.\n\n" + third, 1, 1);
  const item: QuizQuestionV2 = { id: "same-page", question: "Chỉ số nào tăng sau hiệu chuẩn?",
    explanation: "Chỉ số M tăng sau hiệu chuẩn.", options: ["M", "N", "P"], correctOptionIds: [0], responseType: "single_best",
    selectionCount: null, cognitiveDemand: "understand", difficulty: "intermediate", questionFamily: "conceptual",
    optionExplanations: ["Tăng sau hiệu chuẩn", "Không khớp quan hệ", "Không khớp quan hệ"],
    sourceExcerpt: "Chỉ số M tăng sau hiệu chuẩn.", startPage: 1, endPage: 1 };
  const fetch = vi.fn().mockImplementation(async () =>
    modelReply({ reviews: [{ id: 1, status: "supported", keys: [3], proof: [{ e: "p1b1", quote: "Chỉ số M tăng sau hiệu chuẩn" }] }] }));
  vi.stubGlobal("fetch", fetch);
  const reserve = async () => {};
  const options = { guidance: "Giữ đúng chỉ số và điều kiện.", objectiveAnchors: new Map() };
  const unique = source("Chỉ số N giảm sau hiệu chuẩn.");
  const ambiguous = source("Chỉ số M tăng sau hiệu chuẩn lần thứ hai.");
  const catalog = (window: typeof unique) => sourceCatalog(window.text, { startPage: 1, endPage: 1 });
  await expect(reviewQuizEvidence([item], catalog(unique), unique, reserve)).resolves.toMatchObject({ withheld: 1 });
  await expect(reviewQuizEvidence([item], catalog(unique), unique, reserve, undefined, undefined, options))
    .resolves.toMatchObject({ questions: [{ sourceLocations: [{ spanId: "p1b2" }] }], rebound: 1, withheld: 0 });
  await expect(reviewQuizEvidence([item], catalog(ambiguous), ambiguous, reserve, undefined, undefined, options))
    .resolves.toMatchObject({ withheld: 1 });
});

it("checks exact witnesses across an allowed page boundary and preserves a complete multi-select key", async () => {
  mockDriveMaps();
  const window = sourceWindow(
    "Page 2\nMẫu kín được đo khi M và N đạt điều kiện theo quy trình\n",
    2, 2,
    { after: { page: 3, text: "và thiết bị đã hiệu chuẩn. Sau hiệu chuẩn, chỉ số M tăng và N giảm." } },
    { startPage: 2, endPage: 3 },
  );
  const catalog = sourceCatalog(window.text, { startPage: 2, endPage: 2 });
  const item: QuizQuestionV2 = { id: "bound", question: "Khi đo mẫu kín đã hiệu chuẩn, những thay đổi nào được nêu?",
    explanation: "M tăng và N giảm trong cùng điều kiện đo.",
    options: ["M tăng", "N giảm", "N tăng"], correctOptionIds: [0, 1], responseType: "select_all",
    selectionCount: null, cognitiveDemand: "understand", difficulty: "intermediate", questionFamily: "conceptual",
    optionExplanations: ["Chiều tăng của M", "Chiều giảm của N", "Đảo chiều của N"],
    sourceExcerpt: "Mẫu kín được đo", startPage: 2, endPage: 2, sourceLocations: [
      { startPage: 2, endPage: 2, spanId: "p2b1", excerpt: "Mẫu kín được đo" },
    ] };
  const owned = { e: "p2b1", quote: "Mẫu kín được đo" };
  const adjacent = { e: "p3b1", quote: "chỉ số M tăng và N giảm" };
  const fetch = vi.fn().mockResolvedValue(modelReply({ reviews: [
    { id: 1, status: "supported", keys: [3, 1], proof: [owned, adjacent] },
    { id: 2, status: "supported", keys: [2, 3], proof: [owned, { ...adjacent, e: "p4b1" }] },
    { id: 3, status: "supported", keys: [1, 2], proof: [owned, { ...adjacent, quote: "cả hai chỉ số tăng" }] },
    { id: 4, status: "supported", keys: [3], proof: [owned, adjacent] },
  ] }));
  vi.stubGlobal("fetch", fetch);
  const reviewed = await reviewQuizEvidence([item, ...["out-of-scope", "misquote", "incomplete-key"].map((id) =>
    ({ ...item, id }))], catalog, window, async () => {});
  expect(reviewed.questions.map(({ id }) => id)).toEqual(["bound"]);
  expect(reviewed.questions[0].sourceLocations?.map(({ spanId }) => spanId)).toEqual(["p2b1", "p3b1"]);
  expect(reviewed.withheld).toBe(3);
  expect(scoreQuiz(reviewed.questions, [[1, 0]])).toBe(1);
  expect(scoreQuiz(reviewed.questions, [[1]])).toBe(0);
});

it("uses grounded feedback for the short quiz group repair and reuses the accepted Drive map", async () => {
  const principal = mockDriveMaps();
  const section = { id: "section-1", title: "Điều kiện áp dụng", source: "heading" as const, startPage: 1, endPage: 2 };
  const text = "Page 1\nMẫu chỉ được đo khi thiết bị đã hiệu chuẩn.\n\nPage 2\n[Excluded from learning input]";
  const semantic = { operationId: "00000000-0000-4000-8000-000000000072", documentId: "short-quiz-source-pdf",
    sourceMd5: "a".repeat(32), kind: "quiz" as const, groupIndex: 0, section, startPage: 1, endPage: 2, text };
  vi.mocked(generationOperation).mockResolvedValue({ schema: 1, subject: principal.sub, kind: semantic.kind,
    id: semantic.operationId, sourceMd5: semantic.sourceMd5, documentId: semantic.documentId,
    startedAt: "2026-11-27T01:00:00.000Z", understandingFormat: "source-spans-v1", quizPlan: QUIZ_PLAN_REVISION });
  const claim = "Mẫu chỉ được đo sau khi thiết bị đã hiệu chuẩn";
  const fetch = vi.fn().mockResolvedValueOnce(modelReply({ targets: [{ k: claim, e: "p2b1" }] }))
    .mockResolvedValueOnce(modelReply({ targets: [{ k: claim, e: "[p1b1]", q: "" }] }));
  vi.stubGlobal("fetch", fetch);

  await expect(prepareSemantic(principal, semantic)).rejects.toBeInstanceOf(GenerationContinuation);
  const saved = await prepareSemantic(principal, semantic);
  const feedback = JSON.parse(fetch.mock.calls[1][1].body).messages[1].content;
  expect(feedback).toContain("Kết quả trước chưa có mệnh đề dùng được với mã đoạn nguồn chính");
  expect(feedback).toContain('"e":"p1b1"');
  expect(saved.understanding.targets).toMatchObject([{ concept: claim, assess: claim, spanId: "p1b1" }]);
  await expect(prepareSemantic(principal, semantic)).resolves.toMatchObject({ ref: saved.ref, reused: true });
  expect(fetch).toHaveBeenCalledTimes(2);
});

it.each(["summary", "quiz"] as const)("binds indexed %s evidence to the visible source and the same operation", async (kind) => {
  const principal = mockDriveMaps();
  const first = "Phương pháp đo này chỉ áp dụng cho mẫu còn kín khi";
  const second = "đã xác minh trạng thái của mẫu.";
  const section = { id: "section-1", title: "Điều kiện áp dụng", source: "heading" as const, startPage: 1, endPage: 2 };
  const semantic = { operationId: "00000000-0000-4000-8000-000000000071", documentId: "indexed-source-pdf",
    sourceMd5: "a".repeat(32), kind, groupIndex: 0, section, startPage: 1, endPage: 1, text: `Page 1\n${first}`,
    boundaryContext: { after: { page: 2, text: `${second}\nBài 9 Các phép đo khác\nĐoạn khác ngoài ngữ cảnh.` } } };
  vi.mocked(generationOperation).mockResolvedValue({ schema: 1, subject: principal.sub, kind, id: semantic.operationId,
    sourceMd5: semantic.sourceMd5, documentId: semantic.documentId, startedAt: "2026-11-27T01:00:00.000Z",
    understandingFormat: "source-spans-v1" });
  const fetch = vi.fn().mockResolvedValueOnce(modelReply({ targets: [{ k: "Điều kiện của phép đo",
    r: "Áp dụng cho mẫu còn kín đã xác minh trạng thái", q: "Phân biệt khi nào áp dụng", i: "compare",
    e: "p1b1", s: ["p2b1"] }] }));
  vi.stubGlobal("fetch", fetch);
  const [prep, joined] = await Promise.all([prepareSemantic(principal, semantic), prepareSemantic(principal, semantic)]);
  expect(joined).toMatchObject({ reused: true, ref: prep.ref });
  expect(prep.understanding).toMatchObject({ format: "source-spans-v1", targets: [{ spanId: "p1b1", sourceExcerpt: first,
    support: [{ page: 2, spanId: "p2b1", excerpt: second }] }] });
  expect(await prepareSemantic(principal, semantic)).toMatchObject({ reused: true, ref: prep.ref });
  semanticRecords.delete(`${principal.accessToken}:${prep.ref}`);
  expect(await prepareSemantic(principal, semantic)).toMatchObject({ ref: prep.ref, understanding: prep.understanding, reused: false });
  expect(fetch).toHaveBeenCalledTimes(1);
  const input: ChunkInput = { ...semantic, chunkIndex: 0, chunkCount: 2, pageCount: 2, requestedCount: 0,
    emptyPages: [], semanticRef: prep.ref, ...(kind === "summary" ? { summaryWorkVersion: SUMMARY_WORK_VERSION,
      summaryProfile: "medical", wordTarget: 100 } : { assessmentWorkVersion: ASSESSMENT_WORK_VERSION }) };
  await expect(processChunk(principal, { ...input, boundaryContext: { after: { page: 2, text: second } } }))
    .rejects.toMatchObject({ status: 502 });
  await expect(processChunk({ sub: "bob", accessToken: "bob-token" }, input)).rejects.toMatchObject({ status: 409 });
  expect(fetch).toHaveBeenCalledTimes(1);
  const body = "Phép đo áp dụng cho mẫu còn kín khi trạng thái mẫu đã được xác minh.";
  const quiz = { question: "Khi nào có thể áp dụng phép đo?", explanation: body, target: prep.understanding.targets[0].id,
    options: [{ text: "Khi mẫu còn kín và đã xác minh trạng thái", correct: true, why: "Đủ hai điều kiện." },
      { text: "Khi mẫu đã mở và được kiểm tra", correct: false, why: "Mẫu phải còn kín." },
      { text: "Khi mẫu kín mà chưa cần xác minh", correct: false, why: "Phải xác minh trạng thái." }],
    evidence: ["p1b1", "p2b1"] };
  const result = { [kind === "quiz" ? "questions" : "blocks"]: kind === "quiz" ? [quiz] :
    [{ text: body, sources: ["p1b1", "p2b1"] }] };
  fetch.mockResolvedValueOnce(modelReply(result));
  const saved = await processChunk(principal, input);
  if ("pending" in saved) throw new Error("Expected a signed result");
  if (kind === "summary") expect(saved.map.summaryBlocks?.[0]).toMatchObject({ text: body,
    sources: [{ page: 1, spanId: "p1b1" }, { page: 2, spanId: "p2b1" }] });
  else expect(saved.map.questions?.[0]).toMatchObject({ objectiveId: prep.understanding.targets[0].id,
    sourceLocations: [{ startPage: 1, spanId: "p1b1", excerpt: first }, { startPage: 2, spanId: "p2b1", excerpt: second }] });
  expect(verifyMap(saved.map, saved.signature)).toBe(true);
  expect(await processChunk(principal, input)).toEqual(saved);
  expect(fetch).toHaveBeenCalledTimes(2);
  const prompt = JSON.parse(fetch.mock.calls.at(-1)![1].body).messages[1].content;
  expect(prompt).toContain("[p2b1]");
  expect(prompt).not.toContain("Đoạn khác ngoài ngữ cảnh.");
});

it("stores useful model prose in one call and reuses its signed Drive map", async () => {
  vi.stubEnv("NVIDIA_API_KEY", "test-key-only");
  vi.stubEnv("SESSION_SECRET", Buffer.alloc(32, 7).toString("base64"));
  const maps = new Map<string, SignedMap>();
  vi.mocked(getMap).mockImplementation(async (_token, name) => maps.get(name) || null);
  vi.mocked(saveMap).mockImplementation(async (_token, name, map) => { maps.set(name, structuredClone(map)); });
  const fixed = "Phương pháp được áp dụng khi có đồng thời điều kiện A và B. Ngoại lệ C cần được loại trừ trước khi áp dụng phương pháp trong tình huống đã nêu. Điều kiện D cũng phải được bảo đảm.";
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ choices: [{ finish_reason: "stop", message: { content: fixed } }] }));
  vi.stubGlobal("fetch", fetch);
  const principal = { sub: "alice", accessToken: "alice-token" };
  const input: ChunkInput = { kind: "summary", operationId: "12345678-1234-1234-1234-123456789abc",
    documentId: "file12345678", sourceMd5: "a".repeat(32), chunkIndex: 0, chunkCount: 1,
    startPage: 1, endPage: 1, pageCount: 1, requestedCount: 0, emptyPages: [],
    text: `Page 1\n${fixed}`,
    section: { id: "section-1", title: "Điều kiện áp dụng", startPage: 1, endPage: 1, source: "heading" },
    summaryProfile: "medical", wordTarget: 40 };
  const result = await processChunk(principal, input);
  if ("pending" in result) throw Error("Expected accepted map");
  expect(result.map.digest).toBe(fixed);
  expect(verifyMap(result.map, result.signature)).toBe(true);
  expect(await processChunk(principal, input)).toEqual(result);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(saveMap).toHaveBeenCalledTimes(1);
  await finalize(principal, { kind: "summary", operationId: input.operationId, documentId: input.documentId,
    sourceMd5: input.sourceMd5, requestedCount: 0, summaryProfile: "medical",
    maps: [JSON.parse(JSON.stringify(result))] });
  expect(saveArtifact).toHaveBeenCalledTimes(1);
  expect(vi.mocked(saveArtifact).mock.calls[0][1].payload).toMatchObject({ text: expect.stringContaining(fixed) });
});

it("prepares quiz and summary independently and reuses only the same signed operation", async () => {
  vi.stubEnv("NVIDIA_API_KEY", "test-key-only");
  vi.stubEnv("SESSION_SECRET", Buffer.alloc(32, 7).toString("base64"));
  const maps = new Map<string, SignedMap>();
  vi.mocked(getMap).mockImplementation(async (_token, name) => maps.get(name) || null);
  vi.mocked(saveMap).mockImplementation(async (_token, name, map) => { maps.set(name, structuredClone(map)); });
  const principal = { sub: "alice", accessToken: "alice-token" };
  const section = { id: "section-1", title: "Hai điều kiện cấu tạo", startPage: 1, endPage: 2, source: "heading" as const };
  const p1 = "Men phủ ngoài thân răng.";
  const p2 = "Ngà nằm dưới men và bao quanh khoang tủy.";
  const text = `Page 1\n${p1}\n\nPage 2\n${p2}`;
  const semantic = { operationId: "12345678-1234-1234-1234-123456789abc",
    documentId: "file12345678", sourceMd5: "a".repeat(32), groupIndex: 0, startPage: 1, endPage: 2, text, section };
  const model = vi.fn().mockResolvedValueOnce(Response.json({ choices: [{ finish_reason: "stop", message: {
    content: JSON.stringify({ targets: [{ p: 1, e: p1, k: "Quan hệ giữa men và ngà", q: "Phân biệt vị trí các mô răng",
      i: "compare", s: [{ p: 2, e: p2 }] }] }),
  } }] }));
  vi.stubGlobal("fetch", model);
  const understood = await prepareSemantic(principal, semantic);
  const refs = sourceEvidence(text).anchors.filter((anchor) => !anchor.marker).map((anchor) => anchor.id).join(";");
  model.mockResolvedValueOnce(Response.json({ choices: [{ finish_reason: "stop", message: {
    content: JSON.stringify({ questions: [{ question: "Men và ngà nằm ở vị trí nào trong thân răng?",
      options: [{ text: "Men ở ngoài, ngà quanh tủy", correct: true, why: "Đủ hai quan hệ trong nguồn." },
        { text: "Ngà nằm ngoài men", correct: false, why: "Ngà nằm dưới men." },
        { text: "Men bao quanh khoang tủy", correct: false, why: "Ngà bao quanh khoang tủy." }],
      explanation: "Men phủ bên ngoài. Ngà nằm dưới men và bao quanh khoang tủy.",
      evidence: refs, target: understood.understanding.targets[0].id }] }),
  } }] }));
  const input: ChunkInput = { ...semantic, kind: "quiz", chunkIndex: 0, chunkCount: 1, pageCount: 2,
    requestedCount: 0, emptyPages: [], semanticRef: understood.ref, assessmentWorkVersion: ASSESSMENT_WORK_VERSION };
  const result = await processChunk(principal, input);
  if ("pending" in result) throw Error("Expected signed map");
  expect(result.map.questions?.[0]).toMatchObject({ objectiveId: understood.understanding.targets[0].id, startPage: 1, endPage: 2 });
  expect(await processChunk(principal, input)).toEqual(result);
  maps.clear();
  expect(await processChunk(principal, input)).toEqual(result);
  await expect(processChunk(principal, { ...input, text: text.replace("dưới", "trên") }))
    .rejects.toMatchObject({ status: 502 });
  await expect(processChunk({ sub: "bob", accessToken: "bob-token" }, input)).rejects.toMatchObject({ status: 409 });
  expect(model).toHaveBeenCalledTimes(2);
  await finalize(principal, { ...input, maps: [JSON.parse(JSON.stringify(result))] });
  expect(vi.mocked(saveArtifact).mock.calls[0][1]).toMatchObject({ completion: "complete",
    assessedObjectiveIds: [understood.understanding.targets[0].id], coveredThroughPage: 2 });

  const summaryOperation = { ...semantic, kind: "summary" as const, operationId: "01234567-1234-1234-1234-123456789abc" };
  model.mockResolvedValueOnce(modelReply({ targets: [{ p: 1, e: p1, k: "Quan hệ giữa men và ngà", q: "Phân biệt vị trí các mô răng",
    i: "compare", s: [{ p: 2, e: p2 }] }] }));
  const summaryContext = await prepareSemantic(principal, summaryOperation);
  expect(summaryContext).toMatchObject({ reused: false, understanding: understood.understanding });
  expect(summaryContext.ref).not.toBe(understood.ref);
  expect(await prepareSemantic(principal, summaryOperation)).toMatchObject({ ref: summaryContext.ref, reused: true });
  expect([...semanticRecords.keys()].some((key) => key.includes("source-context-"))).toBe(false);
  const summary: ChunkInput = { ...summaryOperation, chunkIndex: 0, chunkCount: 1, pageCount: 2,
    requestedCount: 0, emptyPages: [], semanticRef: summaryContext.ref, summaryWorkVersion: SUMMARY_WORK_VERSION,
    summaryProfile: "medical", wordTarget: 65 };
  await expect(processChunk(principal, { ...summary, semanticRef: understood.ref })).rejects.toMatchObject({ status: 409 });
  const body = "Men phủ ngoài thân răng. Ngà ở dưới men và bao quanh khoang tủy.";
  model.mockResolvedValueOnce(Response.json({ choices: [{ finish_reason: "stop", message: {
    content: JSON.stringify({ blocks: [{ heading: "Cấu tạo thân răng", text: body, sources: ["p1b1", "p2b1"] }] }),
  } }] }));
  const digest = await processChunk(principal, summary);
  if ("pending" in digest) throw Error("Expected signed summary");
  expect(digest.map.summaryBlocks?.[0]).toMatchObject({ text: body,
    sources: [{ page: 1, blockId: "p1b1" }, { page: 2, blockId: "p2b1" }] });
  expect(JSON.parse(model.mock.calls.at(-1)![1].body).messages[1].content)
    .toContain(understood.understanding.targets[0].concept);
  maps.clear();
  expect(await processChunk(principal, summary)).toEqual(digest);
  expect(model).toHaveBeenCalledTimes(4);
  await finalize(principal, { ...summary, maps: [JSON.parse(JSON.stringify(digest))] });
  expect(vi.mocked(saveArtifact).mock.calls.at(-1)?.[1]).toMatchObject({ completion: "complete",
    payload: { text: expect.stringContaining(body), studySections: [{ sectionId: section.id, blocks: digest.map.summaryBlocks }] } });
});

it("reopens only the unfinished quiz brief, keeps saved items and promotes the same operation", async () => {
  const principal = mockDriveMaps();
  const section = { id: "section-1", title: "Điều kiện phép đo", source: "heading" as const, startPage: 1, endPage: 2 };
  const first = "Mẫu A được giữ kín trong bước đo và được kiểm tra sau đó.";
  const second = "Mẫu B chỉ được mở ở bước đối chiếu, trước khi ghi kết quả.";
  const text = `Page 1\n${first}\n\nPage 2\n${second}`;
  const semantic = { operationId: "00000000-0000-4000-8000-000000000010", documentId: "repair-quiz-pdf",
    sourceMd5: "a".repeat(32), groupIndex: 0, section, startPage: 1, endPage: 2, text };
  const targets = Array.from({ length: 18 }, (_, i) => ({ p: i < 9 ? 1 : 2, e: i < 9 ? first : second,
    k: `Quan hệ ${i + 1}`, q: `Phân biệt điều kiện ${i + 1}` }));
  const fetch = vi.fn().mockResolvedValueOnce(modelReply({ targets }));
  vi.stubGlobal("fetch", fetch);
  const { ref } = await prepareSemantic(principal, semantic);
  const draft = (question: string) => ({ question, options: [{ text: "Trước khi ghi", correct: true, why: "Phù hợp trình tự." },
    { text: "Sau khi ghi", correct: false, why: "Đảo trình tự." }, { text: "Khi đọc kết quả", correct: false, why: "Khác bước." }],
    explanation: "Phân biệt các bước theo mô tả.", evidence: "E1" });
  fetch.mockImplementation(async (_url, init) => {
    const prompt = JSON.parse(init.body).messages[1].content;
    return prompt.includes("trang 1–1") ? modelReply({ questions: [draft("Kiểm tra mẫu A ở bước nào?")] }) :
      modelReply({ questions: [] }, "length");
  });
  const input: ChunkInput = { ...semantic, kind: "quiz", chunkIndex: 0, chunkCount: 1, pageCount: 2,
    requestedCount: 0, emptyPages: [], semanticRef: ref, assessmentWorkVersion: ASSESSMENT_WORK_VERSION };
  const partial = await processChunk(principal, input);
  if ("pending" in partial) throw Error("Expected signed partial");
  expect(partial.map.retryWork).toHaveLength(1);
  expect(partial.map.questions).toHaveLength(1);
  await finalize(principal, { ...input, maps: [partial] });
  expect(vi.mocked(saveArtifact).mock.calls.at(-1)?.[1]).toMatchObject({ completion: "partial", resumable: true });
  const partialKey = vi.mocked(saveArtifact).mock.calls.at(-1)?.[2];
  expect(partialKey).toContain(":partial:1:");
  expect(await processChunk(principal, input)).toEqual(partial);
  expect(fetch).toHaveBeenCalledTimes(3);

  const resume = { ...input, resumeId: "00000000-0000-4000-8000-000000000011" };
  fetch.mockResolvedValueOnce(modelReply({ questions: [draft("Mẫu B được mở lúc nào?")] }, "length"));
  const revised = await processChunk(principal, resume);
  if ("pending" in revised) throw Error("Expected signed revised partial");
  expect(revised.map.questions).toHaveLength(2);
  expect(revised.map.segmentStatus).toBe("partial");
  expect(await processChunk(principal, resume)).toEqual(revised);
  expect(fetch).toHaveBeenCalledTimes(4);
  expect(JSON.parse(fetch.mock.calls.at(-1)![1].body).messages[1].content).toContain("trang 2–2");
  await finalize(principal, { ...input, maps: [revised] });
  expect(vi.mocked(saveArtifact).mock.calls.at(-1)?.[2]).not.toBe(partialKey);

  fetch.mockResolvedValueOnce(modelReply({ questions: [] }));
  const complete = await processChunk(principal, { ...resume, resumeId: "00000000-0000-4000-8000-000000000012" });
  if ("pending" in complete) throw Error("Expected signed complete map");
  expect(complete.map.questions).toEqual(revised.map.questions);
  expect(complete.map.retryWork).toEqual([]);
  expect(fetch).toHaveBeenCalledTimes(5);
  await finalize(principal, { ...input, maps: [complete] });
  expect(vi.mocked(saveArtifact).mock.calls.at(-1)?.[1]).toMatchObject({ completion: "complete" });
  expect(vi.mocked(saveArtifact).mock.calls.at(-1)?.[2]).toBe(input.operationId);
});

// TESTING.md T05 · Observe Summary rejection at the signed map and artifact boundaries.
it("publishes a continued Summary without the rejected block and preserves the earlier artifact", async () => {
  const principal = mockDriveMaps();
  const passages = [
    "Mẫu A được đo sau khi hiệu chuẩn thiết bị.",
    "Mẫu B được kiểm tra bằng quy trình độc lập.",
    "Mẫu C được giữ kín trong thời gian quan sát.",
  ];
  const section = { id: "section-1", title: "Điều kiện đo mẫu", startPage: 1, endPage: 3, source: "heading" as const };
  const input: ChunkInput = { kind: "summary", operationId: "00000000-0000-4000-8000-000000000081",
    documentId: "verify-summary-repair-pdf", sourceMd5: "a".repeat(32), section, startPage: 1, endPage: 3, pageCount: 3,
    text: passages.map((passage, index) => "Page " + (index + 1) + "\n" + passage).join("\n\n"),
    chunkIndex: 0, chunkCount: 1, requestedCount: 0, emptyPages: [], summaryWorkVersion: SUMMARY_WORK_VERSION,
    summaryProfile: "medical", wordTarget: 100 };
  vi.mocked(generationOperation).mockResolvedValue({ schema: 1, subject: principal.sub, kind: input.kind,
    id: input.operationId, documentId: input.documentId, sourceMd5: input.sourceMd5, startedAt: "2026-12-17T01:00:00.000Z",
    executionPlan: NEMOTRON_COMPACT_PLAN, understandingFormat: "source-spans-v1", summaryVerification: 1 });
  const blocks = passages.map((text, index) => ({ text, sources: ["p" + (index + 1) + "b1"] }));
  const targets = blocks.map(({ text, sources }) => ({ k: text, e: sources[0] }));
  const verdict = (index: number, status: "supported" | "unsupported" = "supported") =>
    ({ id: "b" + (index + 1), status, sourceIds: blocks[index].sources });
  const fetch = vi.fn().mockResolvedValueOnce(modelReply({ targets, blocks: blocks.slice(0, 2) }))
    .mockResolvedValueOnce(modelReply({ blocks: [verdict(0), verdict(1)], coverage: [] }))
    .mockResolvedValueOnce(modelReply({ targets, blocks: blocks.slice(2) }))
    .mockResolvedValueOnce(modelReply({ blocks: [verdict(0, "unsupported"), verdict(1), verdict(2)], coverage: [] }));
  vi.stubGlobal("fetch", fetch);

  await expect(processChunk(principal, input)).rejects.toBeInstanceOf(GenerationContinuation);
  const prior = await processChunk(principal, input);
  if ("pending" in prior) throw new Error("Expected signed partial Summary");
  expect(prior.map.summaryBlocks?.map(({ text }) => text)).toEqual(passages.slice(0, 2));
  await finalize(principal, { ...input, maps: [prior] });
  const priorSave = vi.mocked(saveArtifact).mock.lastCall!;

  const continuation = { ...input, resumeId: "00000000-0000-4000-8000-000000000082" };
  await expect(processChunk(principal, continuation)).rejects.toBeInstanceOf(GenerationContinuation);
  const revised = await processChunk(principal, continuation);
  if ("pending" in revised) throw new Error("Expected signed continued Summary");
  expect(verifyMap(revised.map, revised.signature)).toBe(true);
  expect(revised.map.summaryBlocks?.map(({ text }) => text)).toEqual(passages.slice(1));
  expect(revised.map.segmentStatus).toBe("partial");
  await finalize(principal, { ...input, maps: [revised] });
  const revisedSave = vi.mocked(saveArtifact).mock.lastCall!;
  expect(revisedSave[1]).toMatchObject({ payload: { studySections: [{ blocks: revised.map.summaryBlocks }] } });
  expect(revisedSave[1].payload).not.toEqual(priorSave[1].payload);
  expect(revisedSave[2]).not.toBe(priorSave[2]);
  expect(prior.map.summaryBlocks?.map(({ text }) => text)).toEqual(passages.slice(0, 2));
  expect(fetch).toHaveBeenCalledTimes(4);
});

it("adds the missing summary paragraph without replacing accepted passages", async () => {
  const principal = mockDriveMaps();
  const first = "Một phép đo dùng mẫu kín để hạn chế ảnh hưởng của môi trường.";
  const second = "Mẫu đông có cách xử lý riêng trước khi áp dụng phép đo.";
  const text = `Page 1\n${first}\n\nPage 2\n${second}`;
  const section = { id: "section-1", title: "Phạm vi của phép đo", source: "heading" as const, startPage: 1, endPage: 2 };
  const semantic = { operationId: "00000000-0000-4000-8000-000000000020", documentId: "repair-summary-pdf",
    sourceMd5: "a".repeat(32), kind: "summary" as const, groupIndex: 0, section, startPage: 1, endPage: 2, text };
  const fetch = vi.fn().mockResolvedValueOnce(modelReply({ targets: [{ p: 1, e: first, k: "Phép đo", r: "Dùng mẫu kín",
    c: "Mẫu đông được xử lý riêng", q: "Phân biệt điều kiện áp dụng", s: [{ p: 2, e: second }] }] }));
  vi.stubGlobal("fetch", fetch);
  const { ref } = await prepareSemantic(principal, semantic);
  const input: ChunkInput = { ...semantic, chunkIndex: 0, chunkCount: 1, pageCount: 2, requestedCount: 0, emptyPages: [],
    semanticRef: ref, summaryWorkVersion: SUMMARY_WORK_VERSION, summaryProfile: "academic", wordTarget: 100 };
  fetch.mockResolvedValueOnce(modelReply({ blocks: [{ text: first, sources: ["p1b1"] }, { text: second, sources: ["p9b1"] }] }));
  const partial = await processChunk(principal, input);
  if ("pending" in partial) throw Error("Expected partial summary");
  expect(partial.map.summaryBlocks).toHaveLength(1);
  expect(await processChunk(principal, input)).toEqual(partial);
  expect(fetch).toHaveBeenCalledTimes(2);
  fetch.mockResolvedValueOnce(modelReply({ blocks: [{ text: second, sources: ["p2b1"] }] }));
  const request = { ...input, resumeId: "00000000-0000-4000-8000-000000000021" };
  const complete = await processChunk(principal, request);
  if ("pending" in complete) throw Error("Expected complete summary");
  expect(complete.map.summaryBlocks?.map((block) => block.text)).toEqual([first, second]);
  expect(complete.map.retryWork).toEqual([]);
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(JSON.parse(fetch.mock.calls.at(-1)![1].body).messages[1].content).toContain("<prior_summary>");
  await finalize(principal, { ...input, maps: [complete] });
  expect(vi.mocked(saveArtifact).mock.calls.at(-1)?.[1]).toMatchObject({ completion: "complete" });
});

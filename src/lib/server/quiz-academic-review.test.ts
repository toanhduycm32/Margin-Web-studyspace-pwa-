import { afterEach, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { NEMOTRON_COMPACT_PLAN, SUMMARY_WORK_VERSION, ASSESSMENT_WORK_VERSION, BOUNDED_QUIZ_PROFILE, NEMOTRON_QUIZ_COVERAGE_PLAN } from "../shared/limits";
import { quizBudgetSourceIdentity } from "../shared/quiz-budget";
import { processChunk, finalize } from "./pipeline";
import { createBoundedQuiz } from "./bounded-quiz";
import { GenerationContinuation, type CheckpointValue } from "./generation-checkpoints";
import { developChapters } from "./chapter-knowledge";
import { loadKnowledge } from "./knowledge-store";
import { researchProfessionalGap } from "./professional-research";
import { generationOperation, saveMap, getMap, saveArtifact } from "./store";
import { verifyMap } from "./crypto";
import { sourceWindow } from "../shared/source-context";
import type { AcademicBrief } from "./academic-brief";
import { generateQuizV5 } from "./quiz-learning-v5";

const steps = vi.hoisted(() => new Map<string, CheckpointValue>());
vi.mock("./checkpoint-store", () => ({ driveCheckpointStore: () => ({
  read: async (key: string) => steps.get(key) ?? null,
  write: async (key: string, value: CheckpointValue) => { steps.set(key, value); },
}) }));
vi.mock("./google", () => ({ findAppData: async () => null }));
vi.mock("./immutable-appdata", () => ({ publishImmutableAppData: async (_t: string, _n: string, entry: unknown) => entry }));
vi.mock("./store", () => ({ generationOperation: vi.fn(), checkedPdf: async () => ({ md5Checksum: "a".repeat(32) }),
  getDocumentRecord: async () => ({}), saveArtifact: vi.fn(), getMap: vi.fn(), saveMap: vi.fn() }));
vi.mock("./knowledge-store", () => ({ loadKnowledge: vi.fn() }));
vi.mock("./professional-research", () => ({ researchProfessionalGap: vi.fn() }));
vi.mock("./ai-admission", () => ({ withAiAdmission: async (_p: unknown, fn: (reserve: () => Promise<void>) => unknown) =>
  fn(async () => {}) }));
afterEach(() => { steps.clear(); vi.resetAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

// Constructed premises. No patient data, remote search or live inference.
const section = { id: "section-1", title: "Điều kiện của phép thử", startPage: 1, endPage: 1, source: "heading" as const };
const premise = "Khi gia nhiệt một lượng khí nhất định trong bình có thể tích cố định, áp suất tăng.";
const control = "Ở nhiệt độ không đổi, khi tăng thể tích bình chứa một lượng khí nhất định thì áp suất giảm.";
const input = { kind: "quiz" as const, section, disputedPages: [],
  window: sourceWindow("Page 1\n" + premise + "\n\n" + control, 1, 1, undefined, section, true) };
const reference = { id: "ext-1", title: "Experimental conditions", year: "2026", url: "https://example.org/conditions",
  abstract: "Heating increases pressure at constant volume in the fixed sample.", limitation: "Fixed sample only.",
  kind: "research_abstract" as const, reviewedAt: "2026-12-15", license: "CC BY 4.0", pmcid: "PMC123" };
const academic: AcademicBrief = { clinicalTarget: 0, professional: [reference],
  context: "Phân biệt đại lượng thay đổi và điều kiện được giữ cố định.", focus: ["Vai trò thể tích"],
  blindEvidence: "Đoạn liên quan không có đáp án." };
const targets = [premise, control].map((k, index) => ({
  k, e: "p1b" + (index + 1), s: [], topic: index ? "Thay đổi thể tích" : "Thay đổi nhiệt độ",
  q: index ? "Khi tăng thể tích mà giữ nguyên nhiệt độ, áp suất thay đổi ra sao?" :
    "Gia nhiệt khi giữ thể tích cố định ảnh hưởng đến áp suất như thế nào?",
  category: "theory", demand: "analyze", format: "single_best", priority: "essential",
  assessment: { applicability: "Lượng khí cố định.", misconception: "Đổi nhầm đại lượng được giữ cố định.",
    demonstration: "Nhận ra đúng chiều thay đổi của áp suất với từng điều kiện." },
}));
const drafts = targets.map((task, index) => ({
  target: "t" + (index + 1), format: "single_best", case: "", question: task.q,
  answers: [{ text: index ? "Áp suất giảm." : "Áp suất tăng.", why: task.k }],
  distractors: [
    { text: index ? "Áp suất tăng." : "Áp suất giảm.", why: "Đáp án đảo chiều biến thiên của áp suất." },
    { text: "Áp suất giữ nguyên.", why: "Áp suất thay đổi dù lượng khí được giữ cố định." },
  ],
  explanation: task.k + (index ? "" : " Đối chiếu [ext-1] quan sát cùng chiều trong mẫu cố định."),
  evidence: [task.e],
}));
const diagnosis = "Chỉ rõ vai trò của điều kiện thể tích trong lời giải.";
const revision = "Khi thể tích cố định, tăng nhiệt độ làm tăng áp suất của cùng lượng khí.";
type Mode = "partial" | "mismatched" | "accept" | "repair" | "unchanged" | "ambiguous" | "wrong-key" | "incomplete" |
  "correct-key" | "stale-key" | "substituted" | "no-alternative" | "malformed-proof" | "repeat-fails";

function simulate(mode: Mode, integration?: (prompt: string) => unknown) {
  vi.stubEnv("NVIDIA_API_KEY", "test-key-only");
  const calls: string[] = [];
  const authored: string[][] = [];
  const blindOrders: string[][] = [];
  const keyRepair = mode === "correct-key" || mode === "stale-key" || mode === "substituted";
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    const { name, schema } = body.response_format.json_schema || { name: "academic" };
    calls.push(name);
    const prompt: string = body.messages[1].content;
    const read = (tag: string) => JSON.parse(prompt.split("<" + tag + ">\n")[1].split("\n</" + tag + ">")[0]);
    const reply = (value: unknown, finish_reason = "stop") => Response.json({
      choices: [{ finish_reason, message: { content: JSON.stringify(value) } }],
    });
    expect(body.reasoning_effort).toBe("high");
    if (name === "summary_source_review") {
      const blocks = read("untrusted_summary");
      const goals = read("untrusted_targets");
      return reply({ blocks: blocks.map(({ id }: { id: string }) => ({ id, status: "supported",
        sourceIds: ["p1b1"], proof: [{ claim: 0, source: "p1b1", quote: premise }] })),
        coverage: goals.map(({ id }: { id: string }) => ({ id, block: "b1" })) });
    }
    if (name === "academic" && integration) return reply(integration(prompt));
    if (name === "quiz_assessment_blueprint") {
      const fields = schema.properties.targets.items.properties;
      expect(fields.e.enum).toContain("p1b1");
      expect(fields.s.items.enum).toEqual(expect.arrayContaining(fields.e.enum));
      for (const id of fields.s.items.enum) {
        expect(id).toMatch(/^p\d+b\d+(s\d+)?$/u);
        expect(prompt).toContain("[" + id + "]");
      }
      expect(prompt).toContain(academic.focus[0]);
      expect(prompt).toContain(academic.context);
      return reply({ targets: targets.slice(0, mode === "partial" ? 2 : 1) });
    }
    if (name === "quiz_authored_items") {
      const refs = read("untrusted_quiz_blueprint").map(({ ref }: { ref: string }) => ref);
      authored.push(refs);
      if (keyRepair) {
        const draft = drafts[0];
        return reply({ questions: [{ ...draft, answers: [draft.distractors[0]],
          distractors: [draft.answers[0], draft.distractors[1]], explanation: "Nhầm chiều thay đổi." }] });
      }
      if (mode === "partial" && authored.length === 1) return reply({ questions: drafts.slice(0, 1) }, "length");
      return reply({ questions: drafts.filter(({ target }) => refs.includes(target)) });
    }
    if (name === "quiz_evidence_verdicts") {
      expect(schema.properties.reviews.items.required).toEqual(expect.arrayContaining(
        ["id", "status", "strongestAlternative", "missing", "choices"]));
      expect(prompt).not.toContain(reference.abstract);
      expect(prompt).not.toContain(academic.context);
      expect(prompt).not.toContain(academic.focus[0]);
      expect(prompt).not.toContain("untrusted_priorities");
      if (!integration) expect(prompt).toContain(academic.blindEvidence);
      expect(prompt).not.toContain(diagnosis);
      expect(prompt).not.toContain(drafts[0].explanation);
      expect(prompt).not.toContain(targets[0].assessment.demonstration);
      return reply({ reviews: read("untrusted_quiz_tasks").map((row: { id: number; question: string; options: string[] }) => {
        const draft = drafts.find(({ question }) => row.question === question)!;
        blindOrders.push(row.options);
        const wrong = mode === "wrong-key" || mode === "repeat-fails" && blindOrders.length === 2;
        const correct = row.options.indexOf(wrong ? draft.distractors[0].text : draft.answers[0].text);
        const alternative = (correct + 1) % row.options.length;
        const choices = row.options.map((_, index) => ({
          choice: index + 1, reason: index === correct ? "Đúng chiều thay đổi." : "Không đúng chiều thay đổi.", proofIds: draft.evidence,
          assessment: index === correct ? "supported" : mode === "ambiguous" ? "ambiguous" : "contradicted",
        }));
        if (mode === "incomplete") choices.pop();
        if (mode === "malformed-proof") choices[alternative].proofIds = ["foreign"];
        return { id: row.id, status: "supported", choices, strongestAlternative: mode === "no-alternative"
          ? correct + 1 : alternative + 1, missing: "" };
      }) });
    }
    if (name === "quiz_option_review") return reply({ checks: schema.properties.checks.items.properties.id.enum
      .map((id: string) => ({ id, relation: "distinct" })) });
    if (name === "quiz_item_verdicts") {
      const review = read("untrusted_quiz_review") as { id: string; question: string; issue?: string; previous?: unknown;
        claimFields: { field: string; text: string; distractor?: number }[] }[];
      // An empty list cannot be a completed approval. Bind the evidence
      // contract to this item's fields even in a multi-question batch.
      const schemaItem = schema.properties.verdicts.items;
      for (const task of review) {
        const branches = schemaItem.anyOf ?? [schemaItem];
        // Ordered constrained decoding must expose every allowed verdict
        // at the same point. The name of the second key is not a decision.
        const related = branches.filter((branch: { properties: { id: { enum: string[] } } }) =>
          branch.properties.id.enum.includes(task.id));
        expect(related.length).toBeGreaterThan(0);
        for (const branch of related) {
          expect(Object.keys(branch.properties).slice(0, 2)).toEqual(["id", "status"]);
          expect(branch.required.slice(0, 2)).toEqual(["id", "status"]);
        }
        for (const branch of branches) {
          const { id, status, claims } = branch.properties;
          if (!id.enum.includes(task.id) || !status.enum.includes("accept")) continue;
          expect(branch.required).toContain("claims");
          expect(branch.required.includes("sameDecision")).toBe(!!task.previous);
          expect(claims.minItems).toBe(task.claimFields.length);
          expect(claims.maxItems).toBe(task.claimFields.length);
          const roles = claims.items.anyOf ?? [claims.items];
          for (const unit of task.claimFields) {
            const matches = roles.filter((role: { properties: { field: { enum: string[] } } }) =>
              role.properties.field.enum.includes(unit.field));
            expect(matches).toHaveLength(1);
            const p = matches[0].properties;
            expect(p.sourceIds.minItems).toBe(1);
            expect(p.quote.minLength).toBe(1);
            expect(p.status.enum).toContain("unsupported");
            expect(p.status.enum.includes("distinguishes")).toBe(unit.distractor !== undefined);
            expect(p.status.enum.includes("supported")).toBe(unit.distractor === undefined ||
              task.claimFields.filter(other => other.distractor === unit.distractor).length > 1);
          }
          expect(status.enum).toEqual(["accept"]);
        }
      }
      return reply({ verdicts: review.map((row) => {
        const task = targets.find(({ q }) => q === row.question)!;
        if (mode === "accept" || mode === "repair") expect(row).toMatchObject({
          independent: { keys: [0], strongestAlternative: expect.any(Number), choices: expect.any(Array) },
        });
        const base = { id: row.id, demand: "analyze", coversTarget: true, sources: [task.e], reason: "Giữ đúng điều kiện." };
        if (keyRepair) {
          expect(row).toMatchObject({ independent: { keys: [1] } });
          const { answers, distractors } = drafts[0];
          if (blindOrders.length === 1) return { ...base, status: "repair", reason: "Khóa đang đảo chiều thay đổi.",
            patch: { options: [distractors[0], answers[0], distractors[1]].map((entry, i) => ({ ...entry, correct: i === 1 })),
              ...(mode === "stale-key" ? {} : { explanation: revision }) } };
          expect(row).toMatchObject({ previous: { question: task.q } });
        }
        if ((mode === "repair" || mode === "unchanged" || mode === "repeat-fails") && calls.filter((stage) => stage === name).length === 1) {
          expect(row.issue).toContain(diagnosis);
          if (mode !== "unchanged") return { ...base, status: "repair", patch: { explanation: revision } };
        }
        return { ...base, status: "accept", sameDecision: mode !== "substituted", claims: row.claimFields.map(({ field, text, distractor }) => {
          const professional = text.startsWith("Đối chiếu") && mode !== "mismatched";
          return { field, status: distractor === undefined ? "supported" : "distinguishes",
            sourceIds: [professional ? reference.id : task.e], quote: professional ? reference.abstract : task.k };
        }) };
      }) });
    }
    throw new Error("Unexpected offline stage " + name);
  }));
  return { calls, authored, blindOrders };
}

function run(limit: number, prior?: Awaited<ReturnType<typeof generateQuizV5>>) {
  return generateQuizV5(input, { evidence: [], existing: [], revision: prior ? 1 : 0,
    coverage: { academic, budget: { limit, range: 0 }, ...(prior ? { prior: prior.quizBlueprint,
      repairItems: prior.questions, academicRepair: { [prior.questions[0].id]: diagnosis } } : {}) } }, async () => {});
}

it("preserves a completed sibling and narrows a reasoning exhaustion to one unfinished slot", async () => {
  const { authored } = simulate("partial");
  const result = await run(2);
  expect(authored).toEqual([["t1", "t2"], ["t2"]]);
  expect(result.questions.map(({ objectiveId }) => objectiveId)).toEqual(["slot-1-1", "slot-1-2"]);
  expect(result.questions[0].externalSources).toEqual([{ title: "[ext-1] " + reference.title, url: reference.url,
    kind: reference.kind, year: reference.year, reviewedAt: reference.reviewedAt, license: reference.license, pmcid: reference.pmcid }]);
  expect(result.questions[1].externalSources).toBeUndefined();
});

it("withholds an externally attributed comparison when its witness is passed off as PDF evidence", async () => {
  simulate("mismatched");
  const result = await run(1);
  expect(result.questions).toHaveLength(0);
  expect(result.quizStages.verificationFailures).toMatchObject({ source_role_mismatch: 1 });
});

it.each(["ambiguous", "incomplete", "wrong-key", "no-alternative", "malformed-proof"] as const)(
  "withholds a superficially accepted item with %s blind evidence", async mode => {
    simulate(mode);
    expect((await run(1)).questions).toEqual([]);
  });

it.each(["correct-key", "stale-key", "substituted"] as const)(
  "requires new option mappings, fresh proof and the same decision for a repaired key (%s)", async mode => {
    const { blindOrders } = simulate(mode);
    const result = await run(1);
    if (mode !== "correct-key") expect(result.questions).toEqual([]);
    else {
      expect(blindOrders).toHaveLength(2);
      expect(blindOrders[1]).not.toEqual(blindOrders[0]);
      expect(result.questions).toMatchObject([{ objectiveId: "slot-1-1", verificationStatus: "repaired",
        correctOptionIds: [1], explanation: revision }]);
      expect(result.questions[0].options[1]).toBe(drafts[0].answers[0].text);
    }
  });

it.each(["repair", "unchanged", "repeat-fails"] as const)("requires a real repair at the rejected objective (%s)", async (mode) => {
  simulate("accept");
  const original = await run(1);
  expect(original.questions).toHaveLength(1);
  const { calls } = simulate(mode);
  const result = await run(1, original);
  expect(calls).not.toContain("quiz_assessment_blueprint");
  expect(calls).not.toContain("quiz_authored_items");
  if (mode !== "repair") {
    expect(result.questions).toHaveLength(0);
    if (mode === "repeat-fails") expect(calls.filter(name => name === "quiz_evidence_verdicts")).toHaveLength(2);
  }
  else {
    expect(calls.filter((name) => name === "quiz_item_verdicts")).toHaveLength(2);
    expect(calls.filter((name) => name === "quiz_evidence_verdicts")).toHaveLength(2);
    expect(result.questions).toMatchObject([{ id: original.questions[0].id, objectiveId: "slot-1-1",
      verificationStatus: "repaired", explanation: revision }]);
    expect(result.questions[0].externalSources).toBeUndefined();
  }
});

it.each([true, false])("routes a signed academic chunk through real provider continuations and publication, goal reached %s", async reached => {
  vi.stubEnv("SESSION_SECRET", Buffer.alloc(32, 7).toString("base64"));
  vi.stubEnv("MARGIN_KNOWLEDGE", "1");
  vi.stubEnv("MARGIN_BOUNDED_QUIZ", "1");
  vi.stubEnv("MARGIN_ACADEMIC_PROFILE", "1");
  const principal = { sub: "alice", accessToken: "dummy" };
  const seed = { id: "00000000-0000-4000-8000-000000000042", documentId: "fixture-gas", sourceMd5: "a".repeat(32) };
  const current = developChapters(principal.sub, seed.documentId, seed.sourceMd5, {
    pageCount: 1, candidates: 1, skipped: [], witnesses: [{ page: 1, chapter: section.title, text: premise }],
  });
  vi.mocked(loadKnowledge).mockResolvedValue({ current: { ...current, title: section.title }, peers: [] });
  vi.mocked(researchProfessionalGap).mockResolvedValue([reference]);
  const text = "Page 1\n" + premise + "\n\n" + control;
  const sealed = createBoundedQuiz(seed, { pageCount: 1, book: false, sections: [section],
    ranges: [{ startPage: 1, endPage: 1, excluded: false, emptyPages: [], educationalSignals: ["r:conditions"],
      sectionIndex: 0, clinicalSignals: 0, sourceHash: createHash("sha256").update(quizBudgetSourceIdentity(text)).digest("hex") }] }, true);
  const operation = { ...seed, ...sealed, schema: 1, subject: principal.sub, kind: "quiz", sourceFormat: "layout-v2",
    understandingFormat: "source-spans-v1", executionPlan: NEMOTRON_QUIZ_COVERAGE_PLAN, quizProfile: BOUNDED_QUIZ_PROFILE,
    academicProfile: { version: "academic-v1", policy: 2 }, knowledge: { id: current.id, peers: [] }, startedAt: "2026-12-15T00:00:00Z" } as const;
  vi.mocked(generationOperation).mockResolvedValue({ ...operation, knowledge: { id: current.id, peers: [] } });
  vi.mocked(getMap).mockResolvedValue(null);
  vi.mocked(saveMap).mockImplementation(async (_token, _name, map) => { vi.mocked(getMap).mockResolvedValue(structuredClone(map)); });
  const request = { ...seed, kind: "quiz" as const, operationId: sealed.id, text, section, startPage: 1, endPage: 1,
    chunkIndex: 0, chunkCount: 1, pageCount: 1, requestedCount: 0, emptyPages: [], assessmentWorkVersion: ASSESSMENT_WORK_VERSION };
  const { calls } = simulate("accept", prompt => {
    const id = current.units[0].id;
    if (prompt.includes("quan hệ có sức giải thích")) return { targets: [
      { claim: premise, scope: academic.context, decision: academic.focus[0], sources: [id] },
    ] };
    if (prompt.includes("thử phản chứng từng quan hệ")) return { gap: "Cơ chế tác động",
      checks: [{ index: 0, status: "supported", proof: [{ id, quote: premise }] }] };
    if (prompt.includes("nội dung từng nguồn ngoài")) return { checks: [{ id: reference.id, agreement: "agrees",
      support: reference.abstract, pdfQuote: premise, applicability: "Thể tích cố định", limitation: "Trong hệ kín", relationship: premise }] };
    if (prompt.includes("bác bỏ từng đối chiếu")) return { checks: [{ id: reference.id, status: "supported", reason: premise }] };
    if (prompt.includes("Kiểm độc lập từng câu")) {
      const { items: [row] } = JSON.parse(prompt.split("\n").at(-1)!);
      expect(row.independent).toMatchObject({ keys: [row.options.indexOf(drafts[0].answers[0].text)],
        strongestAlternative: expect.any(Number), choices: expect.any(Array) });
      return { checks: [{ id: row.id, status: "accept", assesses: true, proof: premise, reason: premise,
        key: [row.options.indexOf(drafts[0].answers[0].text)] }],
        priorities: [{ index: 0, id: row.id, status: reached ? "assessed" : "missing", reason: premise }] };
    }
    throw Error("Unexpected simulated request");
  });
  for (let i = 0; i < 16; i++) {
    const before = calls.length;
    try {
      const map = await processChunk(principal, request);
      if ("pending" in map) throw Error("Unexpected pending");
      expect(verifyMap(map.map, map.signature)).toBe(true);
      expect(map.map.questions).toHaveLength(1);
      expect(map.map.knowledgeRefs).toContain(current.units[0].id);
      await finalize(principal, { ...request, maps: [map] });
      expect(saveArtifact).toHaveBeenCalledTimes(1);
      expect(vi.mocked(saveArtifact).mock.lastCall?.[1]).toMatchObject({
        professionalNotes: [{ pdfQuote: premise, support: reference.abstract, url: reference.url }],
        assessmentReview: { clinical: 0, theory: 1, unresolved: reached ? [] : academic.focus },
        completion: reached ? "complete" : "partial",
      });
      expect(researchProfessionalGap).toHaveBeenCalledOnce();
      expect(calls.filter(name => name === "academic")).toHaveLength(5);
      vi.stubEnv("MARGIN_ACADEMIC_PROFILE", "0");
      await expect(finalize(principal, { ...request, maps: [map] })).rejects.toMatchObject({ code: "ACADEMIC_PROFILE_CHANGED" });
      return;
    } catch (error) {
      if (!(error instanceof GenerationContinuation)) throw error;
      expect(calls.length - before).toBe(1);
    }
  }
  throw Error("Unbounded provider replay");
});

it("publishes a checked academic Summary without hiding external material in the textbook text", async () => {
  vi.stubEnv("SESSION_SECRET", Buffer.alloc(32, 7).toString("base64"));
  vi.stubEnv("MARGIN_KNOWLEDGE", "1");
  vi.stubEnv("MARGIN_VERIFY_SUMMARY", "1");
  vi.stubEnv("MARGIN_ACADEMIC_PROFILE", "1");
  const principal = { sub: "alice", accessToken: "dummy" };
  const seed = { id: "00000000-0000-4000-8000-000000000044", documentId: "fixture-gas", sourceMd5: "a".repeat(32) };
  const current = developChapters(principal.sub, seed.documentId, seed.sourceMd5, {
    pageCount: 1, candidates: 1, skipped: [], witnesses: [{ page: 1, chapter: section.title, text: premise }],
  });
  vi.mocked(loadKnowledge).mockResolvedValue({ current: { ...current, title: section.title }, peers: [] });
  vi.mocked(researchProfessionalGap).mockResolvedValue([reference]);
  vi.mocked(generationOperation).mockResolvedValue({ ...seed, schema: 1, subject: principal.sub, kind: "summary",
    sourceFormat: "layout-v2", understandingFormat: "source-spans-v1", executionPlan: NEMOTRON_COMPACT_PLAN,
    summaryVerification: 1, academicProfile: { version: "academic-v1", policy: 2 }, knowledge: { id: current.id, peers: [] },
    startedAt: "2026-12-15T00:00:00Z" });
  vi.mocked(getMap).mockResolvedValue(null);
  vi.mocked(saveMap).mockImplementation(async (_token, _name, map) => { vi.mocked(getMap).mockResolvedValue(structuredClone(map)); });
  const request = { ...seed, kind: "summary" as const, operationId: seed.id, text: "Page 1\n" + premise, section,
    startPage: 1, endPage: 1, chunkIndex: 0, chunkCount: 1, pageCount: 1, requestedCount: 0, emptyPages: [],
    summaryWorkVersion: SUMMARY_WORK_VERSION, summaryProfile: "academic" as const, wordTarget: 100 };
  const relation = "Chứng cứ đối chiếu có phạm vi riêng.";
  const { calls } = simulate("accept", prompt => {
    const id = current.units[0].id;
    if (prompt.includes("quan hệ có sức giải thích")) return { targets: [
      { claim: premise, scope: academic.context, decision: academic.focus[0], sources: [id] },
    ] };
    if (prompt.includes("thử phản chứng từng quan hệ")) return { gap: "Cơ chế tác động",
      checks: [{ index: 0, status: "supported", proof: [{ id, quote: premise }] }] };
    if (prompt.includes("nội dung từng nguồn ngoài")) return { checks: [{ id: reference.id, agreement: "agrees",
      support: reference.abstract, pdfQuote: premise, applicability: "Thể tích cố định", limitation: "Trong hệ kín", relationship: relation }] };
    if (prompt.includes("bác bỏ từng đối chiếu")) return { checks: [{ id: reference.id, status: "supported", reason: premise }] };
    expect(prompt).toContain(relation);
    return { targets: [{ k: premise, q: targets[0].q, e: "p1b1" }], blocks: [{ text: premise, sources: ["p1b1"] }] };
  });
  for (let i = 0; i < 14; i++) {
    try {
      const map = await processChunk(principal, request);
      if ("pending" in map) throw Error("Unexpected pending");
      await finalize(principal, { ...request, maps: [map] });
      const result = vi.mocked(saveArtifact).mock.lastCall?.[1];
      expect(result).toMatchObject({ completion: "complete", professionalNotes: [{ relationship: relation }],
        academicReview: { unresolved: 0, unreviewed: 0 } });
      expect(result?.payload).toMatchObject({ text: expect.stringContaining(premise) });
      expect(JSON.stringify(result?.payload)).not.toContain(relation);
      expect(calls).toHaveLength(6);
      return;
    } catch (error) {
      if (!(error instanceof GenerationContinuation)) throw error;
    }
  }
  throw Error("Unbounded provider replay");
});

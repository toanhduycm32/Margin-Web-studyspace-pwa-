import { academicSlots } from "../../../scripts/academic-slots.mjs";
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseEnv } from "node:util";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { afterEach, expect, it, vi } from "vitest";
import { GET as config } from "@/app/api/config/route";
import { GET as me } from "@/app/api/auth/me/route";
import { POST as importPdf } from "@/app/api/library/route";
import { POST as knowledge } from "@/app/api/library/[id]/knowledge/route";
import { GET as list } from "@/app/api/library/[id]/artifacts/route";
import { POST as begin } from "@/app/api/ai/begin/route";
import { POST as chunk } from "@/app/api/ai/chunk/route";
import { POST as finalize } from "@/app/api/ai/finalize/route";
import { GET as reopen } from "@/app/api/artifacts/[id]/route";
import { GET as attempts, POST as submit } from "@/app/api/artifacts/[id]/attempts/route";
import { ApiError } from "../client/api";
import { artifactSourceNavigation } from "../client/artifact-source";
import { extractTextPages } from "../client/extract";
import { finalizeRequest } from "../client/finalize-request";
import { learningRequest } from "../client/learning-request";
import { academicWitnesses, prepareStudySource, summaryBoundaryContext } from "../client/learning-source";
import { ProviderBackpressure } from "../client/provider-backpressure";
import { createQuizBudgetInput } from "../client/quiz-budget-source";
import { completedPrefix, runDependentWorkPool } from "../client/work-pool";
import { newOptionOrders } from "../shared/attempt-order";
import { ASSESSMENT_WORK_VERSION, BOUNDED_QUIZ_PROFILE, QUIZ_COVERAGE_CONTINUATION_STEPS, NEMOTRON_QUIZ_COVERAGE_PLAN } from "../shared/limits";
import { correctOptionIds } from "../shared/quiz";
import { allocateQuizBudget, quizBudgetOperationId, quizBudgetOperationIdentity } from "../shared/quiz-budget";
import type { ArtifactRecord, AttemptRecord, GenerationOperation, SignedMap } from "../shared/types";
import { documentId, persist, testToken, virtualDrive } from "./academic-book-drive.fixture";
import { controlledReply, correct, fixture, research, support } from "./academic-book-provider.fixture";
import { verifyMap } from "./crypto";
import { NEMOTRON_MODEL } from "./nvidia";
import { inferenceTrace } from "./provider-dispatch";
import { sessionCookie } from "./session";

const origin = "http://localhost:3000";
const email = "learner@example.org";
type Route = (request: Request, context: { params: Promise<{ id: string }> }) => Promise<Response>;
type Log = (event: string, details: object) => void;
const post = (input: unknown) => ({ method: "POST", body: JSON.stringify(input) });
const sha256 = (input: string | Buffer) => createHash("sha256").update(input).digest("hex");
const subject = (live: boolean) => live ? "test-book" : "test-control";
const auth = async (log: Log, live: boolean) => {
  const cookie = sessionCookie({ sub: subject(live), accessToken: testToken, email, refreshToken: "test-only",
    connectedAt: new Date().toISOString(), expiresAt: Date.now() + 86_400_000 }).split(";")[0];
  const current = await me(new Request(origin + "/api/auth/me", { headers: { cookie } }));
  const marker = current.headers.get("X-Margin-Session");
  if (!current.ok || !marker) throw Error("Test session not established");
  return async <T>(handler: Route, path: string, init: RequestInit = {}, id = documentId) => {
    const headers = new Headers(init.headers);
    headers.set("origin", origin);
    headers.set("cookie", cookie);
    headers.set("X-Margin-Session", marker);
    if (init.body && !headers.has("content-type")) headers.set("content-type", "application/json");
    const start = Date.now();
    const response = await handler(new Request(origin + "/api/" + path, { ...init, headers }),
      { params: Promise.resolve({ id }) });
    const value = await response.json();
    log("route", { path, status: response.status, elapsedMs: Date.now() - start, code: value.code, stage: value.stage,
      requestBytes: typeof init.body === "string" ? Buffer.byteLength(init.body) :
        init.body instanceof Uint8Array ? init.body.byteLength : undefined,
      jsonBytes: Buffer.byteLength(JSON.stringify(value)) });
    if (!response.ok) throw new ApiError(response.status, value.error, value.code, value.retryAfterMs);
    return value as T;
  };
};

function configure(live: boolean, secret: string) {
  if (live) {
    const local = parseEnv(readFileSync(".env.local", "utf8"));
    for (const name of ["NVIDIA_API_KEY", "MARGIN_LOCAL_LONG_RUNNING", "MARGIN_LOCAL_AI_IDLE_MS",
      "AI_DAILY_CALL_LIMIT", "AI_ACCOUNT_CONCURRENCY", "AI_PROCESS_CONCURRENCY"]) {
      if (local[name]) vi.stubEnv(name, local[name]);
    }
    if (!process.env.NVIDIA_API_KEY || process.env.VERCEL) throw Error("Local NVIDIA configuration required");
  } else {
    vi.stubEnv("NVIDIA_API_KEY", "controlled-test");
    vi.stubEnv("MARGIN_LOCAL_LONG_RUNNING", "1");
  }
  vi.stubEnv("APP_ORIGIN", origin);
  vi.stubEnv("AUTHORIZED_GOOGLE_EMAILS", email);
  vi.stubEnv("SESSION_SECRET", secret);
  vi.stubEnv("MARGIN_ACADEMIC_PROFILE", "1");
  vi.stubEnv("MARGIN_BOUNDED_QUIZ", "1");
  vi.stubEnv("MARGIN_KNOWLEDGE", "1");
  vi.stubEnv("MARGIN_ACADEMIC_CHALLENGER", undefined);
}

const active = new AsyncLocalStorage<{ index: number }>();

// A 200 header alone says nothing about completion of a streamed answer.
// A process loss after a billable send (even between response and checkpoint)
// therefore stops replay until the private receipt has been reconciled.
function unconfirmed(row: { upstreamStatus?: number; outcome?: string; failureClass?: string }) {
  return !row.upstreamStatus || [202, 408].includes(row.upstreamStatus) ||
    row.upstreamStatus >= 500 || row.upstreamStatus >= 300 && row.upstreamStatus < 400 ||
    row.upstreamStatus < 300 && row.outcome !== "completed" && row.failureClass !== "app_422:MODEL_OUTPUT_EXHAUSTED";
}

// Explicit, one-shot loss acceptance is separate from an upstream receipt.
// Only a known no-header transport failure can be replaced. Scope comes from
// the provider trace (concurrent workers may change the outer log context).
type AttemptEvent = { event: string; attemptId: string; replaces?: string; part?: number; phase?: string;
  operationId?: string; upstreamStatus?: number; failureClass?: string; digest?: string };
function recoveryPlan(rows: AttemptEvent[], operationId: string | undefined, approved: string[]) {
  const sent = new Map<string, AttemptEvent>();
  const pending = new Set<string>();
  const errors = new Map<string, AttemptEvent>();
  const used = new Set<string>();
  for (const row of rows) {
    if (row.event === "send") {
      if (sent.has(row.attemptId)) throw Error("Duplicate journal identity");
      if (row.replaces) {
        if (!pending.delete(row.replaces) || used.has(row.replaces)) throw Error("Invalid replacement lineage");
        used.add(row.replaces);
      }
      sent.set(row.attemptId, row);
      pending.add(row.attemptId);
    } else if (row.event === "receipt") pending.delete(row.attemptId);
    else if (row.event === "ai_provider") errors.set(row.attemptId, row);
  }
  const permits = new Map<number, { phase: string; id: string; digest: string }>();
  for (const id of pending) {
    const send = sent.get(id);
    const trace = errors.get(id);
    if (!operationId || !approved.includes(id) || send?.replaces || !send?.digest ||
        trace?.operationId !== operationId || !trace.part || permits.has(trace.part) || !trace.phase ||
        trace.upstreamStatus !== undefined || trace.failureClass !== "TypeError")
      throw Error("Unconfirmed provider dispatch. Reconcile the journal before resuming.");
    permits.set(trace.part, { phase: trace.phase, id, digest: send.digest });
  }
  if (approved.some(id => !used.has(id) && !pending.has(id))) throw Error("Unknown replacement approval");
  return permits;
}

function transport(dir: string, live: boolean, sourceMd5: string, size: number, log: Log,
  recovery?: { operationId?: string; approved: string[]; probe?: boolean }) {
  let drive = virtualDrive(dir, sourceMd5, size, !live);
  const network = globalThis.fetch;
  const pending = new Set<string>();
  const reserved = new Map<number, string>();
  const completed = new Map<number, string>();
  const ledger = join(dir, "events.jsonl");
  const rows = existsSync(ledger) ? readFileSync(ledger, "utf8").trim().split("\n").map(line => JSON.parse(line)) : [];
  const permits = recoveryPlan(rows, recovery?.operationId, recovery?.approved ?? []);
  const probed = new Set<number>();
  function confirm(attemptId: string) {
    log("receipt", { attemptId });
    pending.delete(attemptId);
  }
  function checkpoint(part: number) {
    const attempt = completed.get(part);
    if (attempt) confirm(attempt);
    completed.delete(part);
  }
  let sent = 0;
  let halted = false;
  vi.spyOn(console, "info").mockImplementation((event, details) => {
    if (!event.startsWith("ai_")) return;
    log(event, Number.isInteger(details?.part) ? { ...details, index: details.part - 1 } : details);
    if (event === "ai_quota" && details.reserved) reserved.set(details.part, details.attemptId);
    if (event === "ai_provider") {
      if (unconfirmed(details)) halted = !recovery?.probe;
      else if (details.upstreamStatus >= 400) confirm(details.attemptId);
      else completed.set(details.part, details.attemptId);
    }
  });
  vi.stubGlobal("fetch", async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(input);
    if (url.origin === "https://www.googleapis.com") return drive(url, init);
    if (url.origin + url.pathname === "https://www.ebi.ac.uk/europepmc/webservices/rest/search"
      && (init.method || "GET") === "GET") {
      if (recovery?.probe) throw Error("Unexpected research in offline recovery");
      log("research", { live });
      return live ? network(url, { ...init, redirect: "error" }) : Response.json(research);
    }
    const trace = inferenceTrace();
    const part = trace?.part;
    const attemptId = part && reserved.get(part);
    const body = JSON.parse(String(init.body));
    if (halted || url.href !== "https://integrate.api.nvidia.com/v1/chat/completions" || init.method !== "POST"
      || body.model !== NEMOTRON_MODEL || body.reasoning_effort !== "high"
      || !part || !attemptId || pending.has(attemptId)) {
      halted = true;
      throw Error("Rejected unreserved or unexpected dispatch");
    }
    reserved.delete(part);
    const permit = permits.get(part);
    const digest = sha256(String(init.body));
    if (permit && (trace?.operationId !== recovery?.operationId || trace?.phase !== permit.phase)) {
      halted = true;
      throw Error("Changed replacement scope");
    }
    if (permit && digest !== permit.digest) {
      // Only the required fields changed for this blind schema migration.
      // Prove the same task, choices, evidence and settings before replacing.
      const old = structuredClone(body);
      const reviews = old.response_format?.json_schema?.schema?.properties?.reviews?.items;
      if (permit.phase !== "quiz_v7_blind" || !reviews ||
          JSON.stringify(reviews.required) !== JSON.stringify(["id", "status", "choices", "strongestAlternative", "missing"]))
        throw Error("Unexpected replacement request");
      reviews.required = ["id", "status"];
      if (sha256(JSON.stringify(old)) !== permit.digest) throw Error("Replacement input drift");
    }
    const detail = { attemptId, index: part - 1, model: body.model, effort: body.reasoning_effort, live,
      phase: trace?.phase, part, operationId: trace?.operationId, replaces: permit?.id,
      sameWire: permit ? digest === permit.digest : undefined,
      bytes: Buffer.byteLength(String(init.body)), schema: body.response_format?.json_schema?.name, digest };
    if (recovery?.probe) {
      log("next-request", detail);
      probed.add(part);
      throw Error("Offline probe ends before dispatch");
    }
    permits.delete(part);
    pending.add(attemptId);
    log("send", detail);
    sent++;
    try {
      return live ? await network(url, { ...init, redirect: "error" }) : controlledReply(body);
    } catch (error) {
      if (!live) console.error(error);
      halted = true;
      throw error;
    }
  });
  return { reconnect: () => { drive = virtualDrive(dir, sourceMd5, size); }, sent: () => sent, checkpoint,
    probed,
    ready: async () => {
      if (halted) throw Error("Uncertain or denied dispatch. Inspect the journal.");
      // Let an admitted request save its receipt. Stop before another chunk,
      // outside the transport so there is no false outbound send or quota.
      if (live && !recovery?.probe && existsSync(join(dir, "pause.requested")))
        throw Object.assign(Error("Operator pause. Inspect saved work before resuming."), { code: "OPERATOR_PAUSE" });
    } };
}

const plan = { kind: "quiz", executionPlan: NEMOTRON_QUIZ_COVERAGE_PLAN, quizProfile: BOUNDED_QUIZ_PROFILE,
  sourceFormat: "layout-v2" } as const;

async function prepare(bytes: Buffer, live: boolean) {
  if (!live) {
    const pages = bytes.toString().split("\f").map((text, i) => ({ page: i + 1, text }));
    const doc = { numPages: pages.length, getOutline: async () => null } as unknown as PDFDocumentProxy;
    return prepareStudySource(doc, pages, plan);
  }
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const pdf = await getDocument({ data: new Uint8Array(bytes), useSystemFonts: true }).promise;
  try {
    if (pdf.numPages !== 222) throw Error("Unexpected PDF page count");
    return await prepareStudySource(pdf, await extractTextPages(pdf, () => {}), plan);
  } finally { await pdf.destroy(); }
}

async function verifyPublication(artifact: ArtifactRecord, sourceMd5: string, live: boolean, log: Log) {
  const read = await auth(log, live);
  const { artifacts } = await read<{ artifacts: { id: string }[] }>(list, "library/" + documentId + "/artifacts");
  expect(artifacts.some(row => row.id === artifact.id)).toBe(true);
  const path = "artifacts/" + artifact.id;
  const { artifact: saved } = await read<{ artifact: ArtifactRecord }>(reopen, path, {}, artifact.id);
  expect(sha256(JSON.stringify(saved))).toBe(sha256(JSON.stringify(artifact)));
  expect(saved.sourceMd5 === sourceMd5).toBe(true);
  if (!("questions" in saved.payload)) throw Error("Expected quiz");
  const { questions } = saved.payload;
  if (!live) {
    expect(saved.professionalNotes?.some(note => note.support === support)).toBe(true);
    expect(questions[0]).toMatchObject({ startPage: 2,
      assessmentMethodSources: [expect.objectContaining({ kind: "assessment_pattern" })] });
  }
  expect(questions.length).toBeGreaterThan(0);
  const order = newOptionOrders(questions, questions.map(q => q.options.map((_, i) => i)));
  const answers = questions.map((q, i) => {
    const key = live ? correctOptionIds(q) : [q.options.indexOf(correct)];
    const selected = order[i].filter(index => key.includes(index));
    if (!live) {
      expect(selected).toEqual(correctOptionIds(q));
      expect(order[i]).not.toEqual(q.options.map((_, index) => index));
    }
    return selected;
  });
  const changed = structuredClone(answers);
  const wrong = order[0].find(index => !answers[0].includes(index));
  if (wrong === undefined) throw Error("No distractor in first question");
  changed[0][0] = wrong;
  const ids: string[] = [];
  for (const [misses, selections] of [answers, changed].entries()) {
    const { attempt } = await read<{ attempt: AttemptRecord }>(submit, path + "/attempts",
      post({ answers: selections, intent: crypto.randomUUID() }), artifact.id);
    expect(attempt.score).toBe(questions.length - misses);
    ids.push(attempt.id);
  }
  const fresh = await auth(log, live);
  const result = await fresh<{ attempts: AttemptRecord[] }>(attempts, path + "/attempts", {}, artifact.id);
  for (const [misses, id] of ids.entries()) {
    expect(result.attempts.find(row => row.id === id)?.score).toBe(questions.length - misses);
  }
  const jump = vi.fn();
  const link = artifactSourceNavigation(saved.sourceMd5, sourceMd5, saved.pageCount, jump);
  for (const q of questions) link.openSourcePage?.(q.startPage);
  link.openSourcePage?.(saved.pageCount + 1);
  artifactSourceNavigation(saved.sourceMd5, "different", saved.pageCount, jump).openSourcePage?.(1);
  expect(jump).toHaveBeenCalledTimes(questions.length);
  log("readback", { count: questions.length, completion: saved.completion, resumable: saved.resumable,
    scoreOracle: live ? "stored key" : "independent fixture", attemptRoundTrips: ids.length, sourceJumps: jump.mock.calls.length });
}

// A worker can finish outside the contiguous publication prefix before a
// different worker fails. Only its own signed partial can authorize its repair.
function repairable(parts: number[], id: string, prefix: SignedMap[], sparse: (SignedMap | null)[]) {
  for (const part of parts) {
    const entry = prefix.find(row => row.map.chunkIndex === part - 1) ??
      sparse.find(row => row?.map.chunkIndex === part - 1);
    if (!Number.isSafeInteger(part) || part < 1 || !entry || entry.map.operationId !== id ||
        entry.map.segmentStatus !== "partial" || !verifyMap(entry.map, entry.signature))
      throw Error("Expected a signed partial range");
  }
}

type Open = { operation: GenerationOperation; dailyCallLimit: number } | { artifact: ArtifactRecord };

async function exercise(dir: string, bytes: Buffer, live: boolean, probe = false) {
  const file = (name: string) => join(dir, name);
  const log: Log = (event, details) => appendFileSync(file("events.jsonl"), JSON.stringify({
    at: new Date().toISOString(), event, index: active.getStore()?.index, ...details,
  }) + "\n", { flush: event === "send" || event === "ai_provider" || event === "receipt" });
  const hash = sha256(bytes);
  const stateFile = file("identity.json");
  if (!existsSync(stateFile)) writeFileSync(stateFile, JSON.stringify({
    hash, budgetNonce: randomUUID(), secret: randomBytes(32).toString("base64"),
  }), { flag: "wx", flush: true });
  const state = JSON.parse(readFileSync(stateFile, "utf8"));
  if (hash !== state.hash) throw Error("Different source on resume");
  configure(live && !probe, state.secret);
  const sourceMd5 = createHash("md5").update(bytes).digest("hex");
  const approved = live ? process.env.MARGIN_B222_REPLACE_ATTEMPTS?.split(",").filter(Boolean) ?? [] : [];
  const wire = transport(dir, live, sourceMd5, bytes.length, log, { operationId: state.id, approved, probe });
  const settings = await (await config()).json();
  if (!settings.academicQuiz || !settings.boundedQuiz || !settings.knowledge) throw Error("Inactive profile");
  log("prepare", { live, workers: settings.aiWorkers });
  const study = await prepare(bytes, live);
  const chunks = study.semanticPlan.coverage;
  const selection = academicWitnesses(study);
  const budgetSource = await createQuizBudgetInput(study.pages, chunks, study.sections, study.materials?.guides, true);
  const budget = allocateQuizBudget(budgetSource, true);
  const id = quizBudgetOperationId(sha256(quizBudgetOperationIdentity(state.budgetNonce, documentId, sourceMd5, budget)));
  const started = probe ? new Set<number>(readFileSync(file("events.jsonl"), "utf8").trim().split("\n")
    .map(line => JSON.parse(line)).filter(r => r.event === "ai_provider" && r.upstreamStatus === 200).map(r => r.part)) : null;
  const work = chunks.flatMap((_, i) => budget.limits[i] && (!started || started.has(i + 1)) ? [i] : []);
  if (!work.length || !study.semanticPlan.groups.length || !budget.academic || live && !budget.book)
    throw Error("No matching academic workload");
  if (state.id && id !== state.id) throw Error("Operation identity drift");
  const open = { id, documentId, sourceMd5, kind: plan.kind, quizProfile: plan.quizProfile, sourceFormat: plan.sourceFormat };
  const send = await auth(log, live);
  const resume = () => send<Open>(begin, "ai/begin", post({ ...open, intent: "resume" }));
  let opened: Open;
  if (state.opened) {
    // A crash replay owns its current nonce. A completed, explicitly resumed
    // partial publication gets one new nonce, shared by every chunk and retry.
    if (JSON.stringify(selection) !== readFileSync(file("witnesses.json"), "utf8") ||
        JSON.stringify(budget) !== readFileSync(file("budget.json"), "utf8"))
      throw Error("Changed witness selection or budget. Keep the existing operation.");
    const requested = live && process.env.MARGIN_B222_REPAIR_PARTS;
    if (requested) {
      if (!/^\d+(,\d+)*$/u.test(requested) || !existsSync(file("maps.json"))) throw Error("Missing recovery scope");
      const parts = [...new Set(requested.split(",").map(Number))].sort((a,b) => a-b);
      const prior: SignedMap[] = JSON.parse(readFileSync(file("maps.json"), "utf8"));
      if (state.resumeId && !state.partialReady) {
        if (JSON.stringify(parts) !== JSON.stringify(state.parts)) throw Error("Resume scope changed");
      } else {
        const sparse = file("all-signed-results.json");
        repairable(parts, id, prior, !state.partialReady && existsSync(sparse) ? JSON.parse(readFileSync(sparse, "utf8")) : []);
        state.parts = parts;
        state.resumeId = randomUUID();
        state.partialReady = false;
        persist(stateFile, state);
        log("repair-scope", { parts, resumeId: state.resumeId });
      }
    } else if (state.partialReady) {
      const prefix: SignedMap[] = JSON.parse(readFileSync(file("maps.json"), "utf8"));
      const planned = budget.limits.flatMap((limit, index) => limit ? [index] : []);
      // An interrupted pool may have committed a readable prefix. Continue
      // the outstanding work with its existing nonce, never reopen a signed
      // partial for a new round merely because the destination was readable.
      if (prefix.length >= planned.length || !prefix.length || prefix.some((entry, index) =>
        entry.map.operationId !== id || entry.map.chunkIndex !== planned[index] || !verifyMap(entry.map, entry.signature)))
        throw Error("Inspect the partial bank. Supply only the authorized repair parts.");
      state.partialReady = false;
      persist(stateFile, state);
    }
    const verify = live && process.env.MARGIN_B222_REVIEW_PARTS;
    if (verify) {
      if (!/^\d+(,\d+)*$/u.test(verify)) throw Error("Invalid review scope");
      const parts = [...new Set(verify.split(",").map(Number))].sort((a, b) => a - b);
      if (state.reviewId) {
        if (JSON.stringify(state.reviewParts) !== JSON.stringify(parts)) throw Error("Review scope changed");
      } else {
        if (parts.some(part => state.parts?.includes(part))) throw Error("Overlapping recovery scope");
        const sparse = file("all-signed-results.json");
        repairable(parts, id, JSON.parse(readFileSync(file("maps.json"), "utf8")),
          existsSync(sparse) ? JSON.parse(readFileSync(sparse, "utf8")) : []);
        state.reviewId = randomUUID();
        state.reviewParts = parts;
        persist(stateFile, state);
        log("review-scope", { parts });
      }
    }
    opened = await resume();
  }
  else {
    if (live && process.env.MARGIN_B222_REPAIR_PARTS) throw Error("Repair requires an existing operation");
    await send(importPdf, "library", post({ fileId: documentId }));
    const indexed = await send<{ id: string; count: number }>(knowledge, "library/" + documentId + "/knowledge",
      post({ sourceMd5, selection }));
    if (!indexed.id || !indexed.count) throw Error("Missing academic witness record");
    persist(file("pages.json"), study.pages);
    persist(file("witnesses.json"), selection);
    persist(file("budget.json"), budget);
    state.id = id;
    state.knowledgeId = indexed.id;
    persist(stateFile, state);
    opened = await send<Open>(begin, "ai/begin", post({ ...open, intent: "fresh", knowledgeId: indexed.id, budgetSource,
      budgetNonce: state.budgetNonce }));
    state.opened = true;
    persist(stateFile, state);
  }
  if ("artifact" in opened) {
    if (!live) throw Error("Controlled Quiz must start with a fresh operation");
    if (opened.artifact.generation?.operationId !== id) throw Error("Foreign publication");
    persist(file("artifact.json"), opened.artifact);
    await verifyPublication(opened.artifact, sourceMd5, live, log);
    return;
  }
  const { operation } = opened;
  if (operation.id !== id || operation.subject !== subject(live) || operation.kind !== "quiz" || operation.sourceMd5 !== sourceMd5
    || operation.knowledge?.id !== state.knowledgeId || operation.academicProfile?.version !== "academic-v1"
    || operation.academicProfile.policy !== 2
    || operation.academicProfile.specialist || operation.understandingFormat !== "source-spans-v1"
    || operation.quizProfile !== plan.quizProfile || operation.sourceFormat !== plan.sourceFormat
    || operation.executionPlan !== plan.executionPlan || JSON.stringify(operation.quizBudget) !== JSON.stringify(budget))
    throw Error("Mismatched sealed operation");
  persist(file("operation.json"), operation);
  log("admitted", { windows: work.length, slots: budget.total, dailyCallLimit: opened.dailyCallLimit,
    operationId: id, academic: operation.academicProfile, executionPlan: operation.executionPlan });
  const common = { kind: plan.kind, documentId, operationId: id, sourceMd5, requestedCount: 0,
    evidenceMode: "research", assessmentWorkVersion: ASSESSMENT_WORK_VERSION };
  const body = (i: number) => {
    const c = chunks[i];
    const recheck = state.reviewParts?.includes(i + 1);
    return post({ ...common, reviewOnly: recheck || undefined,
      resumeId: recheck ? state.reviewId : state.parts?.includes(i + 1) ? state.resumeId : undefined,
      chunkIndex: i, chunkCount: chunks.length, startPage: c.startPage, endPage: c.endPage,
      pageCount: study.pages.length, emptyPages: c.emptyPages, text: c.text, excluded: c.excluded,
      section: budget.sections[budget.ranges[i].sectionIndex], boundaryContext: summaryBoundaryContext(chunks, i, true),
      quizStudyGuide: c.groupIndex === null ? undefined : study.materials?.guides.get(c.section.id) });
  };
  if (!live) {
    vi.stubEnv("MARGIN_ACADEMIC_PROFILE", "0");
    await expect(send(chunk, "ai/chunk", body(work[0]))).rejects.toMatchObject({ code: "ACADEMIC_PROFILE_CHANGED" });
    expect(wire.sent()).toBe(0);
    vi.stubEnv("MARGIN_ACADEMIC_PROFILE", "1");

    // The simulated control follows today's public wire. The historical path
    // below still owns its signed-map checkpoints, including recovery probes.
    type Segment = import("../shared/quiz-view").SegmentRef;
    type Practice = import("../shared/quiz-view").Practice;
    type Pending = { pending: true; maxRequests?: number; focusedTargets?: number };
    const { reopenSegments } = await import("./quiz-view");
    const { getArtifact } = await import("./store");

    // Keep status observable without changing the shared authenticated caller.
    const request = async <T>(client: typeof send, handler: Route, path: string, init: RequestInit = {}, key = documentId) => {
      let status = 0;
      const value = await client<T>(async (req, context) => {
        const response = await handler(req, context);
        status = response.status;
        return response;
      }, path, init, key);
      return { status, value };
    };
    const checkedSegment = (result: Segment, index: number) => {
      expect(result).toStrictEqual({ version: "segment-v1", index, ref: expect.stringMatching(/\S/) });
      expect(result.ref).not.toContain("held-out-key");
      return result;
    };
    const pressure = new ProviderBackpressure(Math.min(6, Math.max(1, settings.aiWorkers || 5)));
    const signal = new AbortController().signal;
    const pool = await runDependentWorkPool<Segment>(work.map(() => ({ dependencies: [] })), () => pressure.workerLimit,
      async job => active.run({ index: work[job] }, async () => {
        const i = work[job];
        let steps = 32;
        for (let step = 0; step < steps; step++) {
          const { status, value } = await learningRequest(pressure, signal, wire.ready, async () => {
            await wire.ready();
            return request<Segment | Pending>(send, chunk, "ai/chunk", body(i));
          }, () => log("throttle", {}));
          wire.checkpoint(i + 1);
          await wire.ready();
          if ("pending" in value) {
            expect(status).toBe(202);
            expect(value.pending).toBe(true);
            expect(Object.keys(value).filter(k => !["pending", "stage", "maxRequests", "focusedTargets"].includes(k))).toEqual([]);
            steps = Math.max(steps, value.maxRequests ?? QUIZ_COVERAGE_CONTINUATION_STEPS * (value.focusedTargets || 1));
            continue;
          }
          expect(status).toBe(200);
          return checkedSegment(value, i);
        }
        throw Error("Unfinished bounded continuation");
      }), (job, completed) => log("progress", { window: work[job], completed, total: work.length }), signal);
    if (pool.error) throw pool.error;
    expect(pool.completed).toBe(work.length);
    const refs = completedPrefix(pool.results);
    expect(refs.map(row => row.index)).toEqual(work);

    const owner = { sub: subject(false), accessToken: testToken };
    const maps = await reopenSegments(owner, refs, common, budget.limits);
    expect(maps.map(({ map }) => map.chunkIndex)).toEqual(work);
    for (const { map, signature } of maps) {
      expect(verifyMap(map, signature)).toBe(true);
      expect(map).toMatchObject({ subject: owner.sub, operationId: id, documentId, sourceMd5 });
    }
    await expect(reopenSegments(owner, refs, { ...common, operationId: randomUUID() }, budget.limits)).rejects.toThrow();
    const before = wire.sent();
    expect(before).toBeGreaterThan(0);
    wire.reconnect();
    const resumed = await resume();
    expect("operation" in resumed && resumed.operation.id).toBe(id);
    const replay = await request<Segment>(send, chunk, "ai/chunk", body(work[0]));
    expect(replay.status).toBe(200);
    // Sealing can issue a different token for the same signed record.
    const replayed = [checkedSegment(replay.value, work[0]), ...refs.slice(1)];
    expect(await reopenSegments(owner, replayed, common, budget.limits)).toStrictEqual(maps);
    expect(wire.sent()).toBe(before);

    const publish = async () => request<{ artifact: Practice }>(send, finalize, "ai/finalize",
      await finalizeRequest({ ...common, maps: refs }));
    const first = await publish();
    expect(first.status).toBe(200);
    expect(await publish()).toStrictEqual(first);
    wire.reconnect();
    const read = await auth(log, false);
    const { artifact } = first.value;
    const path = "artifacts/" + artifact.id;
    const listing = await read<{ artifacts: { id: string }[] }>(list, "library/" + documentId + "/artifacts");
    expect(listing.artifacts.map(row => row.id)).toEqual([artifact.id]);
    expect(await request(read, reopen, path, {}, artifact.id)).toStrictEqual(first);

    // Read the private oracle only in this fixture. Check the public shape
    // independently instead of calling the production projection as expected.
    const bank = await getArtifact(testToken, artifact.id);
    if (!("questions" in bank.payload)) throw Error("Expected a private Quiz bank");
    const { questions } = bank.payload;
    expect(bank.completion).toBe("partial");
    expect(questions).toHaveLength(1);
    const [question] = questions;
    expect(bank.professionalNotes?.some(note => note.support === support)).toBe(true);
    expect(question).toMatchObject({ startPage: 2, responseType: "single_best",
      assessmentMethodSources: [expect.objectContaining({ kind: "assessment_pattern" })] });
    if (!("responseType" in question)) throw Error("Expected a typed question");
    const nonempty = expect.stringMatching(/\S/);
    expect(first.value).toStrictEqual({ artifact: {
      id: bank.id, kind: "quiz", view: "practice-v1", section: false, stamp: nonempty,
      documentId, sourceMd5, createdAt: bank.createdAt, completion: bank.completion,
      ...(bank.resumable !== undefined ? { resumable: bank.resumable } : {}),
      pageCount: bank.pageCount, readablePages: bank.readablePages, emptyPages: bank.emptyPages,
      coveredThroughPage: bank.coveredThroughPage, generation: { operationId: id, startedAt: operation.startedAt },
      groups: [{ id: "0", title: "Bài 1", indices: [0], startPage: expect.any(Number) }],
      payload: { questions: [{
        id: nonempty, question: question.question, options: question.options,
        startPage: question.startPage, endPage: question.endPage, responseType: question.responseType,
        shuffle: true, ...(question.clinicalCase ? { clinicalCase: question.clinicalCase } : {}),
        ...(question.responseType === "select_n" ? { selectionCount: question.selectionCount } : {}),
      }] },
    } });
    expect(JSON.stringify(first.value)).not.toContain("held-out-key");
    expect(JSON.stringify(first.value)).not.toContain(support);
    const jump = vi.fn();
    const link = artifactSourceNavigation(artifact.sourceMd5, sourceMd5, artifact.pageCount, jump);
    link.openSourcePage?.(artifact.payload.questions[0].startPage);
    link.openSourcePage?.(artifact.pageCount + 1);
    artifactSourceNavigation(artifact.sourceMd5, "different", artifact.pageCount, jump).openSourcePage?.(1);
    expect(jump.mock.calls).toEqual([[2]]);

    const events = readFileSync(file("events.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line));
    const audit = academicSlots(budget, maps, bank, events);
    expect(audit.allocated).toBe(2);
    expect(audit.counts.retained).toBe(1);
    const retained = audit.slots.filter((slot: { result: string }) => slot.result === "retained");
    expect(retained).toHaveLength(1);
    expect(retained[0].survivor).toBe(question.id);
    expect(retained[0].history).toContainEqual(expect.objectContaining({ normalized: true, solved: true, reviewed: true }));

    const original = question.options.map((_, i) => i);
    const [order] = newOptionOrders(questions, [original]);
    expect(order).not.toEqual(original);
    const key = order.filter(i => question.options[i] === correct);
    expect(key).toHaveLength(1);
    expect(key).toEqual(correctOptionIds(question));
    const wrong = order.find(i => !key.includes(i));
    if (wrong === undefined) throw Error("No distractor in the fixture");
    const receipts: AttemptRecord[] = [];
    const attemptsPath = path + "/attempts";
    for (const [misses, selection] of [key, [wrong]].entries()) {
      const intent = randomUUID();
      const answers = [selection];
      const result = await request<{ attempt: AttemptRecord }>(read, submit, attemptsPath,
        post({ answers, intent }), artifact.id);
      expect(result).toStrictEqual({ status: 200, value: { attempt: {
        schema: 2, id: nonempty, artifactId: artifact.id, documentId, intent, answers,
        createdAt: nonempty, questionCount: 1, score: 1 - misses,
      } } });
      receipts.push(result.value.attempt);
    }
    expect(receipts[0].id).not.toBe(receipts[1].id);
    expect(receipts[0].intent).not.toBe(receipts[1].intent);
    wire.reconnect();
    const fresh = await auth(log, false);
    for (const attempt of receipts) {
      expect(await fresh(attempts, attemptsPath + "?intent=" + attempt.intent, {}, artifact.id))
        .toStrictEqual({ attempt });
      expect(await fresh(attempts, attemptsPath + "?attemptId=" + attempt.id, {}, artifact.id))
        .toStrictEqual({ attempt, stamp: artifact.stamp, questions });
    }
    const history = await fresh<{ attempts: { id: string }[] }>(attempts, attemptsPath, {}, artifact.id);
    const byId = (a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id);
    const rows = receipts.map(({ id, createdAt, score, questionCount }) => ({ id, createdAt, score, questionCount }));
    history.attempts.sort(byId);
    expect(history).toStrictEqual({ attempts: rows.sort(byId) });
    expect(wire.sent()).toBe(before);
    process.stdout.write("Controlled Quiz " + JSON.stringify({ indices: work, sends: before,
      finalSends: wire.sent(), bankCount: listing.artifacts.length, completion: artifact.completion,
      allocated: audit.allocated, retained: audit.counts.retained,
      scores: receipts.map(row => row.score), historyCount: rows.length }) + "\n");
    return;
  }
  const pressure = new ProviderBackpressure(Math.min(6, Math.max(1, settings.aiWorkers || 5)));
  const signal = new AbortController().signal;
  const pool = await runDependentWorkPool<SignedMap>(work.map(() => ({ dependencies: [] })), () => pressure.workerLimit,
    async job => active.run({ index: work[job] }, async () => {
      const i = work[job];
      let steps = 32;
      for (let step = 0; step < steps; step++) {
        const result = await learningRequest(pressure, signal, wire.ready, async () => {
          await wire.ready();
          return send<SignedMap | { pending: true; maxRequests?: number; focusedTargets?: number }>(chunk, "ai/chunk", body(i));
        }, () => log("throttle", {}));
        wire.checkpoint(i + 1);
        await wire.ready();
        if ("pending" in result) {
          steps = Math.max(steps, result.maxRequests ?? QUIZ_COVERAGE_CONTINUATION_STEPS * (result.focusedTargets || 1));
          continue;
        }
        if (result.map.chunkIndex !== i || !verifyMap(result.map, result.signature)) throw Error("Invalid signed map");
        log("verified", { questions: result.map.questions?.length, slots: budget.limits[i], steps: step + 1 });
        return result;
      }
      throw Error("Unfinished bounded continuation");
    }), (job, completed) => log("progress", { window: work[job], completed, total: work.length }), signal, probe ? (_error, job) => wire.probed.has(work[job] + 1) : undefined);
  if (probe) {
    expect(wire.sent()).toBe(0);
    expect(pool.completed + wire.probed.size).toBe(work.length);
    return;
  }
  const maps = completedPrefix(pool.results);
  if (pool.error) persist(file("all-signed-results.json"), pool.results);
  persist(file("maps.json"), maps);
  if (pool.error) log("interruption", { prefix: maps.length, code: (pool.error as ApiError).code });
  if ((pool.error as ApiError | undefined)?.code === "OPERATOR_PAUSE") throw pool.error;
  if (!maps.length) throw pool.error || Error("No maps");
  if (!live) {
    const before = wire.sent();
    expect(before).toBeGreaterThan(0);
    wire.reconnect();
    const resumed = await resume();
    expect("operation" in resumed && resumed.operation.id).toBe(id);
    const retrieved = await send<SignedMap>(chunk, "ai/chunk", body(work[0]));
    expect(retrieved.signature).toBe(maps[0].signature);
    expect(wire.sent()).toBe(before);
  }
  const { artifact } = await send<{ artifact: ArtifactRecord }>(finalize, "ai/finalize",
    await finalizeRequest({ ...common, maps, partial: pool.error ? true : undefined }));
  persist(file("artifact.json"), artifact);
  if (artifact.generation?.operationId !== id) throw Error("Unexpected generation");
  wire.reconnect();
  await verifyPublication(artifact, sourceMd5, live, log);
  const events = readFileSync(file("events.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line));
  const audit = academicSlots(budget, maps, artifact, events);
  if (live) persist(file("slots.json"), audit);
  else {
    expect(audit.counts.retained).toBe(1);
    expect(audit.slots[0].history).toContainEqual(expect.objectContaining({ normalized: true, solved: true, reviewed: true }));
  }
  if (!pool.error && artifact.completion === "partial" && artifact.resumable) {
    state.partialReady = true;
    persist(stateFile, state);
  }
  if (pool.error) throw pool.error;
}

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

it("drains a requested operator pause without dispatch or loss of continuation", async () => {
  const dir = mkdtempSync(join(tmpdir(), "margin-pause-"));
  try {
    const wire = transport(dir, true, "fixture", 1, () => {});
    await wire.ready();
    writeFileSync(join(dir, "pause.requested"), "");
    await expect(wire.ready()).rejects.toMatchObject({ code: "OPERATOR_PAUSE" });
    expect(wire.sent()).toBe(0);
    // Read-only inspection is allowed while live work is paused.
    const inspection = transport(dir, true, "fixture", 1, () => {}, { approved: [], probe: true });
    await inspection.ready();
    expect(inspection.sent()).toBe(0);
    rmSync(join(dir, "pause.requested"));
    await wire.ready();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it("blocks an outstanding send on restart before installing a live transport", () => {
  const dir = mkdtempSync(join(tmpdir(), "margin-pending-"));
  try {
    const ledger = join(dir, "events.jsonl");
    const entry = (event: string, attemptId: string) => appendFileSync(ledger, JSON.stringify({ event, attemptId }) + "\n");
    entry("send", "a");
    entry("send", "b");
    entry("receipt", "b");
    expect(() => transport(dir, true, "fixture", 1, () => {})).toThrow("Unconfirmed provider dispatch");
    entry("receipt", "a");
    expect(transport(dir, false, "fixture", 1, () => {}).sent()).toBe(0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it("allows only an explicitly accepted first loss in the same operation and never retries its replacement", () => {
  const send = { event: "send", attemptId: "original", digest: "digest" };
  const failure = { event: "ai_provider", attemptId: "original", operationId: "one", part: 3, phase: "blind", failureClass: "TypeError" };
  const replacement = { ...send, attemptId: "next", replaces: "original" };
  const recover = (rows: AttemptEvent[], ids = ["original"]) => recoveryPlan(rows, "one", ids);
  expect(recover([send, failure]).get(3)).toMatchObject({ phase: "blind", id: "original" });
  expect(() => recover([send, failure], [])).toThrow();
  expect(() => recover([send, { ...failure, operationId: "two" }])).toThrow();
  expect(() => recover([send, { ...failure, upstreamStatus: 200 }])).toThrow();
  expect(() => recover([send, failure, replacement, { ...failure, attemptId: "next" }], ["next"])).toThrow();
  expect(recover([send, failure, replacement, { event: "receipt", attemptId: "next" }]).size).toBe(0);
});

let controlPassed = false;
it("admits, verifies, resumes, publishes and grades the controlled quiz through real routes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "margin-fixture-"));
  try {
    await exercise(dir, Buffer.from(fixture), false);
    expect(unconfirmed({ upstreamStatus: 200, outcome: "failed" })).toBe(true);
    expect(unconfirmed({ upstreamStatus: 504 })).toBe(true);
    expect(unconfirmed({ upstreamStatus: 502 })).toBe(true);
    expect(unconfirmed({ upstreamStatus: 403 })).toBe(false);
    const { signMap } = await import("./crypto");
    const map = { chunkIndex: 5, operationId: "own", segmentStatus: "partial" } as SignedMap["map"];
    const saved = { map, signature: signMap(map) };
    expect(() => repairable([6], "own", [], [null, saved])).not.toThrow();
    expect(() => repairable([6], "other", [], [saved])).toThrow();
    expect(() => repairable([6], "own", [{ ...saved, signature: "invalid" }], [saved])).toThrow();
    expect(() => repairable([5], "own", [], [saved])).toThrow();
    controlPassed = true;
  }
  catch (error) {
    console.error(readFileSync(join(dir, "events.jsonl"), "utf8").slice(-1600));
    throw error;
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 60_000);

it.skipIf(process.env.MARGIN_B222_LIVE !== "1")("runs one private B222 operation, resuming only its sealed identity", async () => {
  if (!controlPassed) throw Error("Controlled route must pass in this process");
  const bytes = readFileSync(process.env.MARGIN_BOOK_PATH!);
  if (bytes.length !== 5406807 || sha256(bytes) !== process.env.MARGIN_B222_SHA256)
    throw Error("Wrong B222 file identity");
  const dir = join(process.cwd(), ".git", "review-fixtures", "academic-book-run");
  mkdirSync(dir, { recursive: true });
  const lock = join(dir, "running.pid");
  writeFileSync(lock, String(process.pid), { flag: "wx" });
  try {
    if (process.env.MARGIN_B222_PREFLIGHT === "1") {
      if (!existsSync(join(dir, "operation.json"))) throw Error("No operation for recovery preflight");
      const snapshot = mkdtempSync(join(dir, "..", "b222-offline-"));
      try {
        cpSync(dir, snapshot, { recursive: true });
        await exercise(snapshot, bytes, true, true);
      } finally {
        const events = join(snapshot, "events.jsonl");
        if (existsSync(events)) {
          const rows = readFileSync(events, "utf8").trim().split("\n").map(line => JSON.parse(line));
          const probes = rows.filter(row => ["next-request", "ai_plan_reused"].includes(row.event))
            .map(row => ({ event: row.event, part: row.part || row.range + 1, phase: row.phase, sameWire: row.sameWire,
              duplicate: row.digest && rows.some(r => r.event === "send" && r.digest === row.digest && !row.replaces) }));
          process.stdout.write("Preflight only " + JSON.stringify(probes) + "\n");
        }
        rmSync(snapshot, { recursive: true, force: true });
      }
    } else await exercise(dir, bytes, true);
  } finally { rmSync(lock); }
}, 86_400_000);

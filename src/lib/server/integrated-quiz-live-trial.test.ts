// Opt-in full-book qualification. Private source and receipts remain under .git.
// This covers local extraction fixture → semantic preparation → research → model
// questions, but deliberately does not claim browser, OAuth, Drive or Vercel.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { afterEach, it } from "vitest";
import { partitionSectionPages } from "../client/extract";
import { ProviderBackpressure } from "../client/provider-backpressure";
import { semanticGroups, semanticWorkOrder } from "../client/semantic-groups";
import { runWorkPool } from "../client/work-pool";
import { prepareDocumentUnderstanding } from "../shared/document-understanding";
import { sectionQuestionFormats } from "../shared/learning-workload";
import { sourceWindow } from "../shared/source-context";
import { classifyStudyDomain } from "../shared/study-rules";
import type { DocumentSection, QuizQuestionV2 } from "../shared/types";
import { retrieveAssessmentEvidence } from "./evidence";
import { assessmentTaskReasoningEffort, semanticTaskReasoningEffort } from "./assessment-reasoning";
import { AppError } from "./errors";
import { generateModelQuestions, modelQuizPrompt } from "./model-centric-generation";
import { callNvidia } from "./nvidia";
import { parseSemantic, semanticPrompt, type SemanticUnderstanding } from "./semantic-understanding";

const identity = process.env.MARGIN_INTEGRATED_TRIAL;
const resumeTrialTwo = identity === "2" && process.env.MARGIN_INTEGRATED_RECOVERY === "1";
const live = /^(?:[123]|refined-[12])$/.test(identity || "") ? it : it.skip;
const path = `.git/review-fixtures/integrated-trial-${identity}.json`;
const hash = (text: string) => createHash("sha256").update(text).digest("hex");
type SemanticReceipt = { group: number; promptHash: string; promptCharacters?: number;
  reasoningEffort?: string; beganAt?: string; completedAt?: string; elapsedMs: number;
  understanding: SemanticUnderstanding; attempts: number; repairPromptHash?: string };
type PartReceipt = { index: number; pages: string; sectionId: string; promptHash: string;
  promptCharacters?: number; reasoningEffort?: string; beganAt?: string; completedAt?: string;
  elapsedMs: number; researchElapsedMs?: number;
  evidenceCount: number; researchCases: number;
  researchSources?: Array<{ title: string; kind?: string; url: string }>;
  questions: QuizQuestionV2[];
  attempts: number; error?: string };
type TrialReceipt = { trial: string; startedAt: string; elapsedMs: number; pageCount: number;
  groups: number; parts: number; semantics: SemanticReceipt[]; results: PartReceipt[];
  providers?: Array<Record<string, unknown>>; research?: Array<Record<string, unknown>> };
const originalInfo = console.info;
afterEach(() => { console.info = originalInfo; });

live("runs a fresh integrated semantic and quiz trial over the full 222-page textbook", async () => {
  const line = readFileSync(".env.local", "utf8").split(/\r?\n/)
    .find((entry) => /^NVIDIA_API_KEY\s*=/.test(entry));
  if (!line) throw new Error("NVIDIA_API_KEY is not configured");
  process.env.NVIDIA_API_KEY = line.slice(line.indexOf("=") + 1).trim().replace(/^['"]|['"]$/g, "");
  process.env.APP_ORIGIN = "http://localhost:3000";
  process.env.MARGIN_LOCAL_LONG_RUNNING = "1";
  delete process.env.VERCEL;
  const fixture = JSON.parse(readFileSync(".git/review-fixtures/current-222-extraction.json", "utf8")) as {
    pages: Array<{ page: number; text: string }>;
    learningPages: Array<{ page: number; text: string }>;
    sections: DocumentSection[] };
  const chunks = partitionSectionPages(fixture.learningPages, fixture.sections).map((chunk) => ({ ...chunk,
    // The learning input intentionally suppresses self-tests/references; only
    // original PDF pages without text are genuine extraction gaps.
    emptyPages: resumeTrialTwo ? chunk.emptyPages : fixture.pages.filter((page) => page.page >= chunk.startPage &&
      page.page <= chunk.endPage && !page.text.trim()).map((page) => page.page),
  }));
  const plan = semanticGroups(chunks);
  const saved: TrialReceipt = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) as TrialReceipt : {
    trial: identity!, startedAt: new Date().toISOString(), elapsedMs: 0, pageCount: fixture.pages.length,
    groups: plan.groups.length, parts: chunks.length, semantics: [], results: [] };
  if (saved.trial !== identity || saved.pageCount !== 222 || saved.parts !== chunks.length ||
      saved.groups !== plan.groups.length) throw new Error("Trial receipt identity does not match source");
  const started = Date.parse(saved.startedAt);
  const persist = () => { saved.elapsedMs = Date.now() - started;
    writeFileSync(path, JSON.stringify(saved, null, 2)); };
  saved.providers ??= []; saved.research ??= [];
  console.info = (...args: unknown[]) => {
    if (args[0] === "ai_provider" && args[1] && typeof args[1] === "object") {
      saved.providers!.push({ at: new Date().toISOString(), ...args[1] as Record<string, unknown> });
      persist();
    }
    if (args[0] === "ai_research" && args[1] && typeof args[1] === "object") {
      saved.research!.push({ at: new Date().toISOString(), ...args[1] as Record<string, unknown> });
      persist();
    }
    originalInfo(...args);
  };
  const pressure = new ProviderBackpressure(5);
  const requested = new Map<number, Promise<SemanticUnderstanding>>();
  const retryable = (error: unknown) => error instanceof AppError && (
    ["PROVIDER_THROTTLED", "PROVIDER_COOLDOWN", "PROVIDER_PENDING", "PROVIDER_UPSTREAM",
      "PROVIDER_NETWORK", "PROVIDER_TIMEOUT"].includes(error.code || "") || error.status === 504);
  const understand = (groupIndex: number): Promise<SemanticUnderstanding> => {
    const existing = requested.get(groupIndex);
    if (existing) return existing;
    const promise = (async () => {
      const group = plan.groups[groupIndex];
      const input = { operationId: `00000000-0000-4000-8000-00000000000${identity === "refined-1" ? "4" : identity === "refined-2" ? "5" : identity}`,
        documentId: "local-trial", sourceMd5: "0".repeat(32), groupIndex,
        section: chunks[group.chunkIndices[0]].section!, startPage: group.startPage,
        endPage: group.endPage, text: group.text };
      const prompt = semanticPrompt(input), promptHash = hash(prompt);
      const semanticEffort = resumeTrialTwo ? "low" : semanticTaskReasoningEffort(input.text);
      const prior = saved.semantics.find((item) => item.group === groupIndex &&
        (item.promptHash === promptHash || resumeTrialTwo && item.understanding.startPage === group.startPage &&
          item.understanding.endPage === group.endPage));
      if (prior) return prior.understanding;
      const callStarted = Date.now();
      let attempts = 0, repairedStructure = false;
      let requestPrompt = prompt;
      for (let retry = 0; retry < 6; retry++) {
        await pressure.wait(new AbortController().signal);
        try {
          attempts++;
          const raw = await callNvidia(requestPrompt, 16000, semanticEffort, async () => {});
          pressure.success();
          const understanding = parseSemantic(raw, input);
          saved.semantics.push({ group: groupIndex, promptHash, promptCharacters: prompt.length,
            reasoningEffort: semanticEffort,
            beganAt: new Date(callStarted).toISOString(), completedAt: new Date().toISOString(),
            elapsedMs: Date.now() - callStarted,
            ...(repairedStructure ? { repairPromptHash: hash(requestPrompt) } : {}),
            understanding, attempts });
          saved.semantics.sort((a, b) => a.group - b.group); persist();
          console.info("integrated_semantic", { trial: identity, group: groupIndex + 1,
            pages: `${group.startPage}-${group.endPage}`, targets: understanding.targets.length,
            elapsedMs: Date.now() - callStarted, attempts });
          return understanding;
        } catch (error) {
          if (error instanceof AppError && error.status === 422 && !repairedStructure && retry < 5) {
            // A readable sibling is kept by parseSemantic. Only a wholly
            // unusable map gets one shorter, explicitly different request.
            repairedStructure = true;
            requestPrompt = `${prompt}\nLượt trước không có đích đọc được. Chỉ viết những quan hệ chắc chắn từ chữ PDF; đóng đủ JSON rồi dừng.`;
            continue;
          }
          if (!retryable(error) || retry === 5) throw error;
          if ((error as AppError).code === "PROVIDER_THROTTLED") pressure.throttle((error as AppError).retryAfterMs);
          if ((error as AppError).code === "PROVIDER_COOLDOWN") pressure.pause((error as AppError).retryAfterMs);
          await new Promise((resolve) => setTimeout(resolve, 1000 * 2 ** retry));
        }
      }
      throw new Error("Semantic preparation failed");
    })();
    requested.set(groupIndex, promise);
    return promise;
  };
  const order = semanticWorkOrder(plan.groups, plan.byChunk);
  const pool = await runWorkPool(chunks.length, () => pressure.limit, async (index) => {
    const chunk = chunks[index], section = chunk.section!;
    const group = plan.byChunk[index];
    if (group === null) return null;
    const semantic = await understand(group);
    const window = sourceWindow(chunk.text, chunk.startPage, chunk.endPage, chunk.boundaryContext, section);
    const lexical = prepareDocumentUnderstanding(chunk.text);
    const target = sectionQuestionFormats(chunk.text, false, lexical).length;
    if (!target) return null;
    const researchStarted = Date.now();
    const evidence = await retrieveAssessmentEvidence(chunk.text,
      classifyStudyDomain(`${section.title}\n${chunk.text}`), section.title);
    const researchElapsedMs = Date.now() - researchStarted;
    const prompt = modelQuizPrompt(window.text, section.title, target,
      window.hasContext ? window : undefined, evidence, lexical, semantic);
    const reasoningEffort = assessmentTaskReasoningEffort(window.text, evidence);
    const promptHash = hash(JSON.stringify({ prompt, reasoningEffort }));
    const prior = saved.results.find((part) => part.index === index &&
      (part.promptHash === promptHash || resumeTrialTwo && part.pages === `${chunk.startPage}-${chunk.endPage}`) &&
      !part.error && part.questions.length);
    if (prior) return prior;
    const callStarted = Date.now();
    let attempts = 0, questions: QuizQuestionV2[] = [], error: string | undefined;
    for (let retry = 0; retry < 5; retry++) {
      await pressure.wait(new AbortController().signal);
      try {
        attempts++;
        const generated = await generateModelQuestions(window.text, section.title, target,
          chunk.startPage, chunk.endPage, async () => {}, undefined, undefined,
          window.hasContext ? window : undefined, evidence, lexical, semantic);
        questions = generated.questions;
        if (generated.outputExhausted) error = "Output exhausted; recovered questions are partial";
        else if (!questions.length) error = "No usable questions";
        else { pressure.success(); error = undefined; }
        break;
      } catch (caught) {
        if (!retryable(caught) || retry === 4) { error = caught instanceof Error ? caught.message : "Unknown failure"; break; }
        if ((caught as AppError).code === "PROVIDER_THROTTLED") pressure.throttle((caught as AppError).retryAfterMs);
        if ((caught as AppError).code === "PROVIDER_COOLDOWN") pressure.pause((caught as AppError).retryAfterMs);
        await new Promise((resolve) => setTimeout(resolve, 1000 * 2 ** retry));
      }
    }
    const result: PartReceipt = { index, pages: `${chunk.startPage}-${chunk.endPage}`,
      sectionId: section.id, promptHash, promptCharacters: prompt.length, reasoningEffort,
      beganAt: new Date(callStarted).toISOString(), completedAt: new Date().toISOString(),
      elapsedMs: Date.now() - callStarted, researchElapsedMs,
      evidenceCount: evidence.length, researchCases: evidence.filter((item) => item.kind === "case_report").length,
      researchSources: evidence.map(({ title, kind, url }) => ({ title, kind, url })),
      questions, attempts, ...(error ? { error } : {}) };
    const previous = saved.results.findIndex((part) => part.index === index);
    if (previous < 0) saved.results.push(result); else saved.results[previous] = result;
    saved.results.sort((a, b) => a.index - b.index); persist();
    console.info("integrated_part", { trial: identity, part: index + 1, pages: result.pages,
      questions: questions.length, attempts, elapsedMs: result.elapsedMs, error });
    return result;
  }, () => {}, undefined, order);
  if (pool.error) throw pool.error;
  const missing = plan.byChunk.flatMap((group, index) => group !== null &&
    !saved.results.some((part) => part.index === index && !part.error && part.questions.length) ? [index + 1] : []);
  if (missing.length) throw new Error(`Whole-book quiz incomplete: parts ${missing.join(", ")}`);
}, 14_400_000);

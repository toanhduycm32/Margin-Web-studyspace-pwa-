// Opt-in cloud-model qualification using a private extraction of the 222-page
// dental textbook. This does not create, replace, or delete a Drive resource.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { it } from "vitest";
import { partitionSectionPages } from "../client/extract";
import { prepareDocumentUnderstanding } from "../shared/document-understanding";
import { sectionQuestionFormats } from "../shared/learning-workload";
import { sourceWindow } from "../shared/source-context";
import type { DocumentSection, QuizQuestionV2 } from "../shared/types";
import { classifyStudyDomain } from "../shared/study-rules";
import { retrieveAssessmentEvidence } from "./evidence";
import { generateModelQuestions, modelQuizPrompt } from "./model-centric-generation";
import { AppError } from "./errors";

const phase = process.env.MARGIN_CLOUD_QUIZ_TRIAL;
const fullBook = phase === "full";
const live = ["1", "2", "3", "full"].includes(phase || "") ? it : it.skip;
const receipt = `.git/review-fixtures/quiz-cloud-trial-${phase}.json`;

type TrialPart = {
  index: number; startPage: number; endPage: number; sectionId: string;
  sectionTitle: string; promptHash: string; sourceCharacters: number;
  target: number; evidenceCount: number; elapsedMs: number;
  questions: QuizQuestionV2[]; omitted?: number; recoveredStructure?: boolean;
  error?: string;
};

live("generates quiz questions from the real 222-page book through the cloud model", async () => {
  const line = readFileSync(".env.local", "utf8").split(/\r?\n/)
    .find((entry) => /^NVIDIA_API_KEY\s*=/.test(entry));
  if (!line) throw new Error("NVIDIA_API_KEY is not configured");
  process.env.NVIDIA_API_KEY = line.slice(line.indexOf("=") + 1).trim().replace(/^['"]|['"]$/g, "");
  // The owner's trial is allowed to run beyond the hosted request limit. The
  // model still runs remotely; this process only prepares text and stores logs.
  process.env.APP_ORIGIN = "http://localhost:3000";
  process.env.MARGIN_LOCAL_LONG_RUNNING = "1";
  process.env.MARGIN_ASSESSMENT_REASONING = "low";
  delete process.env.VERCEL;

  const fixture = JSON.parse(readFileSync(".git/review-fixtures/current-222-extraction.json", "utf8")) as {
    learningPages: Array<{ page: number; text: string }>;
    sections: DocumentSection[];
  };
  const chunks = partitionSectionPages(fixture.learningPages, fixture.sections);
  const selected = fullBook
    ? chunks.map((_, index) => index).filter((index) => {
      const chunk = chunks[index];
      return chunk.section?.role !== "front_matter" && sectionQuestionFormats(chunk.text, false,
        prepareDocumentUnderstanding(chunk.text)).length > 0;
    })
    : [63, 115, 162].map((page) => chunks.findIndex((chunk) =>
      chunk.startPage <= page && chunk.endPage >= page));
  if (selected.some((index) => index < 0)) throw new Error("Trial source pages were not partitioned");
  const results: TrialPart[] = fullBook && existsSync(receipt)
    ? (JSON.parse(readFileSync(receipt, "utf8")) as { results?: TrialPart[] }).results || [] : [];
  const started = Date.now();
  const workers = fullBook ? 3 : 2;
  let providerWorkers = workers;
  const runPart = async (index: number) => {
    const chunk = chunks[index];
    const section = chunk.section!;
    if (section.role === "front_matter") return;
    const window = sourceWindow(chunk.text, chunk.startPage, chunk.endPage,
      chunk.boundaryContext, section);
    const understanding = prepareDocumentUnderstanding(chunk.text);
    const target = sectionQuestionFormats(chunk.text, false, understanding).length;
    if (!target) return;
    const evidence = await retrieveAssessmentEvidence(chunk.text,
      classifyStudyDomain(`${section.title}\n${chunk.text}`), section.title);
    const prompt = modelQuizPrompt(window.text, section.title, target,
      window.hasContext ? window : undefined, evidence, understanding);
    const promptHash = createHash("sha256").update(prompt).digest("hex");
    if (results.some((part) => part.index === index && part.promptHash === promptHash &&
      !part.error && part.questions.length)) return;
    const callStarted = Date.now();
    let result: TrialPart;
    try {
      let generated: Awaited<ReturnType<typeof generateModelQuestions>> | undefined;
      for (let retry = 0; retry < 5 && !generated; retry++) {
        try {
          generated = await generateModelQuestions(window.text, section.title, target,
            chunk.startPage, chunk.endPage, async () => {}, undefined, undefined,
            window.hasContext ? window : undefined, evidence, understanding);
        } catch (error) {
          if (!(error instanceof AppError) || error.status !== 429 || retry === 4) throw error;
          providerWorkers = Math.max(1, providerWorkers - 1);
          const delay = 20_000 * (retry + 1) + Math.random() * 5_000;
          console.info("quiz_cloud_retry", { part: index + 1, retry: retry + 1,
            workers: providerWorkers, delayMs: Math.round(delay) });
          await new Promise((resolve) => setTimeout(resolve, delay));
        }
      }
      if (!generated) throw new Error("Quiz generation returned no result");
      result = { index, startPage: chunk.startPage, endPage: chunk.endPage,
        sectionId: section.id, sectionTitle: section.title, promptHash,
        sourceCharacters: window.text.length, target, evidenceCount: evidence.length,
        elapsedMs: Date.now() - callStarted, questions: generated.questions,
        omitted: generated.omitted, recoveredStructure: generated.recoveredStructure };
    } catch (error) {
      result = { index, startPage: chunk.startPage, endPage: chunk.endPage,
        sectionId: section.id, sectionTitle: section.title, promptHash,
        sourceCharacters: window.text.length, target, evidenceCount: evidence.length,
        elapsedMs: Date.now() - callStarted, questions: [],
        error: error instanceof Error ? error.message : "Unknown error" };
    }
    const existing = results.findIndex((part) => part.index === index);
    if (existing >= 0) results[existing] = result;
    else results.push(result);
    results.sort((a, b) => a.index - b.index);
    writeFileSync(receipt, JSON.stringify({ phase, pageCount: fixture.learningPages.length,
      chunkCount: chunks.length, selected, elapsedMs: Date.now() - started, results }, null, 2));
    console.info("quiz_cloud_trial", { phase, part: index + 1,
      pages: `${chunk.startPage}-${chunk.endPage}`, target,
      questions: result.questions.length, elapsedMs: result.elapsedMs,
      error: result.error });
  };
  // Match the reader's adaptive worker reduction after an upstream 429.
  let cursor = 0;
  await Promise.all(Array.from({ length: workers }, async (_, worker) => {
    while (cursor < selected.length) {
      if (worker >= providerWorkers) {
        await new Promise((resolve) => setTimeout(resolve, 1_000));
        continue;
      }
      await runPart(selected[cursor++]);
    }
  }));
  if (selected.some((index) => !results.some((part) => part.index === index &&
      !part.error && part.questions.length))) {
    throw new Error(fullBook ? "Whole-book quiz trial was incomplete" : "Representative quiz trial was incomplete");
  }
}, fullBook ? 14_400_000 : 3_600_000);

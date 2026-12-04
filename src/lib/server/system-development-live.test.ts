import { readFileSync, writeFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import type { DocumentSection } from "../shared/types";
import { constructAssessmentWork } from "./assessment-work";
import { assessmentWorkEffort, semanticTaskReasoningEffort } from "./assessment-reasoning";
import { retrieveOpportunityEvidence } from "./evidence";
import { assessmentWorkPrompt, generateModelQuestions } from "./model-centric-generation";
import { callNvidia } from "./nvidia";
import { parseSemantic, semanticPrompt, type SemanticUnderstanding } from "./semantic-understanding";

const live = process.env.MARGIN_SYSTEM_PROBE === "1" ? it : it.skip;
live("constructs and executes work from real local Vietnamese textbook understanding", async () => {
  const line = readFileSync(".env.local", "utf8").split(/\r?\n/).find((entry) => /^NVIDIA_API_KEY\s*=/.test(entry));
  if (!line) throw new Error("NVIDIA_API_KEY is not configured");
  process.env.NVIDIA_API_KEY = line.slice(line.indexOf("=") + 1).trim().replace(/^['"]|['"]$/g, "");
  process.env.APP_ORIGIN = "http://localhost:3000";
  process.env.MARGIN_LOCAL_LONG_RUNNING = "1";
  delete process.env.VERCEL;
  const fixture = JSON.parse(readFileSync(".git/review-fixtures/current-222-extraction.json", "utf8")) as {
    learningPages: Array<{ page: number; text: string }>; sections: DocumentSection[] };
  const clinical = process.env.MARGIN_SYSTEM_CLINICAL_PROBE === "1";
  const startPage = clinical ? 162 : 159, endPage = clinical ? 164 : 160;
  const section = fixture.sections.find((row) => row.startPage <= startPage && row.endPage >= endPage)!;
  const text = fixture.learningPages.slice(startPage - 1, endPage).map((row) => `Page ${row.page}\n${row.text}`).join("\n\n");
  const input = { operationId: "00000000-0000-4000-8000-000000000000", documentId: "private-probe-document",
    sourceMd5: "0".repeat(32), groupIndex: 0, section, startPage, endPage, text };
  const replay = process.env.MARGIN_SYSTEM_REUSE_UNDERSTANDING === "1";
  const file = `.git/review-fixtures/system-development-${startPage}-${endPage}`;
  const receipts: unknown[] = [];
  const log = console.info.bind(console);
  const capture = vi.spyOn(console, "info").mockImplementation((event, ...details) => {
    if (event === "ai_provider") receipts.push(details[0]);
    log(event, ...details);
  });
  try {
    const start = Date.now();
    const semanticEffort = semanticTaskReasoningEffort(text);
    const understanding = replay ? (JSON.parse(readFileSync(`${file}.json`, "utf8")) as { understanding: SemanticUnderstanding }).understanding :
      parseSemantic(await callNvidia(semanticPrompt(input), 16_000, semanticEffort, async () => {}), input);
    const tasks = constructAssessmentWork(text, understanding);
    const preparedMs = Date.now() - start;
    expect(tasks.length).toBeGreaterThan(0);
    expect(understanding.targets.some((target) => target.blockIds?.length)).toBe(true);
    if (tasks.length > 3) throw new Error("The bounded diagnostic would exceed three assessment requests.");
    const results = await Promise.all(tasks.map(async (task) => {
      const began = Date.now();
      const evidence = task.mode === "clinical" ? await retrieveOpportunityEvidence(task.understanding.targets) : [];
      const preparationMs = Date.now() - began;
      const result = await generateModelQuestions(task.source, section.title, task.suggestedQuestions,
        task.startPage, task.endPage, async () => {}, undefined, undefined, undefined,
        evidence, undefined, task.understanding, task);
      return { task, evidence, preparationMs, elapsedMs: Date.now() - began,
        promptCharacters: assessmentWorkPrompt(task, section.title, evidence).length,
        effort: assessmentWorkEffort(task, evidence), result };
    }));
    writeFileSync(`${file}${replay ? "-reuse" : ""}.json`, JSON.stringify({
      preparedMs, elapsedMs: Date.now() - start, semanticEffort, understanding, results, receipts, replay,
    }, null, 2));
    console.info("system_probe", { preparedMs, elapsedMs: Date.now() - start, semanticEffort,
      targets: understanding.targets.length, verified: understanding.targets.filter((target) => target.blockIds?.length).length,
      results: results.map(({ task, result, evidence, preparationMs, elapsedMs, promptCharacters, effort }) =>
        ({ mode: task.mode, assigned: task.understanding.targets.length, evidence: evidence.length, preparationMs,
          elapsedMs, promptCharacters, effort, questions: result.questions.length, omitted: result.omitted,
          linked: result.questions.filter((question) => question.objectiveId).length })) });
    expect(results.flatMap(({ result }) => result.questions).length).toBeGreaterThan(0);
  } finally { capture.mockRestore(); }
}, 900_000);

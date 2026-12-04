// Opt-in local integration check. Private model output stays under ignored .git/review-fixtures.
import { readFileSync, writeFileSync } from "node:fs";
import { expect, it } from "vitest";
import { isVietnameseProse } from "../shared/education";
import { callNvidia } from "./nvidia";
import { modelQuizPrompt, normalizeModelQuestions } from "./model-centric-generation";
import type { SemanticUnderstanding } from "./semantic-understanding";

const live = process.env.MARGIN_REFINEMENT_PROBE === "1" ? it : it.skip;
live("uses source-quoted semantic work to write a small Vietnamese quiz", async () => {
  const line = readFileSync(".env.local", "utf8").split(/\r?\n/)
    .find((entry) => /^NVIDIA_API_KEY\s*=/.test(entry));
  if (!line) throw new Error("NVIDIA_API_KEY is not configured");
  process.env.NVIDIA_API_KEY = line.slice(line.indexOf("=") + 1).trim().replace(/^['"]|['"]$/g, "");
  process.env.APP_ORIGIN = "http://localhost:3000";
  process.env.MARGIN_LOCAL_LONG_RUNNING = "1";
  delete process.env.VERCEL;
  const fixture = JSON.parse(readFileSync(".git/review-fixtures/current-222-extraction.json", "utf8")) as {
    learningPages: Array<{ page: number; text: string }> };
  const semantic = JSON.parse(readFileSync(".git/review-fixtures/semantic-probe-159-medium.json", "utf8"))
    .understanding as SemanticUnderstanding;
  const source = [159, 160].map((page) => `Page ${page}\n${fixture.learningPages[page - 1].text}`).join("\n\n");
  const started = Date.now();
  const raw = await callNvidia(modelQuizPrompt(source, "BÀI 7: BỆNH LÝ TỦY RĂNG", 3,
    undefined, [], undefined, semantic), 16384, "low", async () => {}, undefined, undefined, true);
  const result = normalizeModelQuestions(raw, source, 159, 160, undefined, [], semantic);
  writeFileSync(".git/review-fixtures/refinement-quiz-159-160.json", JSON.stringify({
    elapsedMs: Date.now() - started, raw, questions: result.questions, omitted: result.omitted,
    recoveredStructure: result.recoveredStructure }, null, 2));
  console.info("refinement_probe", { elapsedMs: Date.now() - started, questions: result.questions.length,
    omitted: result.omitted, linked: result.questions.filter((question) => question.objectiveId).length,
    vietnamese: result.questions.filter((question) => isVietnameseProse(question.question)).length });
  expect(result.questions.length).toBeGreaterThan(0);
  expect(result.questions.every((question) => isVietnameseProse(question.question))).toBe(true);
  expect(result.questions.some((question) => question.objectiveId)).toBe(true);
}, 900_000);

const replay = process.env.MARGIN_REFINEMENT_REPLAY === "1" ? it : it.skip;
replay("rechecks saved provider output after a source-binding code change", () => {
  const fixture = JSON.parse(readFileSync(".git/review-fixtures/current-222-extraction.json", "utf8")) as {
    learningPages: Array<{ page: number; text: string }> };
  const semantic = JSON.parse(readFileSync(".git/review-fixtures/semantic-probe-159-medium.json", "utf8"))
    .understanding as SemanticUnderstanding;
  const source = [159, 160].map((page) => `Page ${page}\n${fixture.learningPages[page - 1].text}`).join("\n\n");
  const saved = JSON.parse(readFileSync(".git/review-fixtures/refinement-quiz-159-160.json", "utf8")) as { raw: string };
  const result = normalizeModelQuestions(saved.raw, source, 159, 160, undefined, [], semantic);
  expect(result.questions).toHaveLength(3);
  expect(result.questions.filter((question) => question.objectiveId)).toHaveLength(3);
  expect(result.questions.every((question) => question.sourceLocations?.length)).toBe(true);
});

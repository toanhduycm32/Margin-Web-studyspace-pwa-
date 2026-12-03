import { readFileSync, writeFileSync } from "node:fs";
import { it } from "vitest";
import { partitionSectionPages } from "../client/extract";
import { semanticGroups } from "../client/semantic-groups";
import type { DocumentSection } from "../shared/types";
import { callNvidia } from "./nvidia";
import type { ReasoningEffort } from "./nvidia";
import { parseSemantic, semanticPrompt } from "./semantic-understanding";

const live = process.env.MARGIN_SEMANTIC_PROBE === "1" ? it : it.skip;
live("prepares inspectable semantic targets from the 222-page PDF", async () => {
  const line = readFileSync(".env.local", "utf8").split(/\r?\n/)
    .find((entry) => /^NVIDIA_API_KEY\s*=/.test(entry));
  if (!line) throw new Error("NVIDIA_API_KEY is not configured");
  process.env.NVIDIA_API_KEY = line.slice(line.indexOf("=") + 1).trim().replace(/^['"]|['"]$/g, "");
  process.env.APP_ORIGIN = "http://localhost:3000";
  process.env.MARGIN_LOCAL_LONG_RUNNING = "1";
  delete process.env.VERCEL;
  const fixture = JSON.parse(readFileSync(".git/review-fixtures/current-222-extraction.json", "utf8")) as {
    pages: Array<{ page: number; text: string }>;
    learningPages: Array<{ page: number; text: string }>; sections: DocumentSection[] };
  const chunks = partitionSectionPages(fixture.learningPages, fixture.sections).map((chunk) => ({ ...chunk,
    emptyPages: fixture.pages.filter((page) => page.page >= chunk.startPage &&
      page.page <= chunk.endPage && !page.text.trim()).map((page) => page.page),
  }));
  const { groups } = semanticGroups(chunks);
  const page = Number(process.env.MARGIN_SEMANTIC_PROBE_PAGE || 159);
  const effort = (process.env.MARGIN_SEMANTIC_PROBE_EFFORT || "medium") as ReasoningEffort;
  if (!Number.isInteger(page) || page < 1 || page > 222 || !["low", "medium", "high"].includes(effort))
    throw new Error("Invalid semantic probe configuration");
  const group = groups.find((item) => item.startPage <= page && item.endPage >= page);
  if (!group) throw new Error("Requested lesson was not prepared");
  const input = { operationId: "00000000-0000-4000-8000-000000000000", documentId: "probe-document",
    sourceMd5: "0".repeat(32), groupIndex: group.index, section: chunks[group.chunkIndices[0]].section!,
    startPage: group.startPage, endPage: group.endPage, text: group.text };
  const started = Date.now();
  const raw = await callNvidia(semanticPrompt(input), 16000, effort, async () => {});
  const parsed = parseSemantic(raw, input);
  writeFileSync(`.git/review-fixtures/semantic-probe-${page}-${effort}.json`, JSON.stringify({
    elapsedMs: Date.now() - started, pages: `${group.startPage}-${group.endPage}`,
    sourceCharacters: group.text.length, effort, understanding: parsed }, null, 2));
  if (parsed.targets.length < 3) throw new Error("Semantic preparation omitted most assessable relations");
}, 900_000);

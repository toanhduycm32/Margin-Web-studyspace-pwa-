import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const origin = new URL(process.env.APP_ORIGIN || "http://localhost:3000");
const database = process.env.MARGIN_STUDY_V7_DB;
const legacy = process.env.MARGIN_RUNTIME_DB;
if (process.env.VERCEL || origin.protocol !== "http:" || origin.hostname !== "localhost" ||
    origin.href !== origin.origin + "/" || !database || !isAbsolute(database) ||
    !legacy || !isAbsolute(legacy) || resolve(legacy) === resolve(database)) {
  throw Error("Set a localhost APP_ORIGIN and separate absolute catalog and legacy SQLite paths.");
}
const env = { ...process.env,
  APP_ORIGIN: origin.origin,
  MARGIN_AUTONOMOUS_STUDY: "1",
  MARGIN_SECTION_WORKER: "1",
  MARGIN_SECTION_QUIZ: "1",
  MARGIN_BOUNDED_QUIZ: "1",
  MARGIN_KNOWLEDGE: "1",
  MARGIN_ACADEMIC_PROFILE: "1",
  MARGIN_ACADEMIC_CHALLENGER: "",
  MARGIN_PRIVATE_STUDY: "0",
  MARGIN_STUDY_WORKFLOW: "catalog-v7",
  MARGIN_STUDY_EVIDENCE_CONTRACT: process.env.MARGIN_STUDY_EVIDENCE_CONTRACT || "5",
  MARGIN_STUDY_CONCURRENCY: process.env.MARGIN_STUDY_CONCURRENCY || "18",
  MARGIN_STUDY_RPM: process.env.MARGIN_STUDY_RPM || "40",
  MARGIN_STUDY_PROFILE: "nemotron-super-high",
  MARGIN_STUDY_MODELS: "nemotron",
  MARGIN_LOCAL_SECTION_RESPONSE_MODEL: "private/nvidia/nemotron-3.5-super-120b-a12b",
  MARGIN_CATALOG_RESPONSE_MODEL: process.env.MARGIN_CATALOG_RESPONSE_MODEL || "nvidia/nemotron-3.5-super-vl-120b-a12b",
  MARGIN_WORKER_SECRET: process.env.MARGIN_WORKER_SECRET || randomBytes(32).toString("hex"),
};
const run = args => spawn(process.execPath, args, { cwd: root, env, stdio: "inherit", windowsHide: true });
const web = run(["node_modules/next/dist/bin/next", "start", "--hostname", "localhost", "--port", origin.port || "80"]);
const worker = run(["scripts/section-quiz-worker.mjs"]);
let stopping = false;
function stop(code) {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  for (const child of [web, worker]) {
    if (child.exitCode === null && child.signalCode === null) child.kill();
  }
}
for (const child of [web, worker]) {
  child.once("exit", code => stop(code ?? 1));
  child.once("error", error => { console.error(error.message); stop(1); });
}
process.once("SIGINT", () => stop(0));
process.once("SIGTERM", () => stop(0));

import type { AttemptRecord } from "./types";
export function validIntent(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

export function canonicalSelection(answers: number[][]) {
  return answers.map(row => [...row].sort((a, b) => a - b));
}

export function confirmsAttempt(receipt: AttemptRecord, id: string, intent: string, answers: number[][]) {
  return receipt?.artifactId === id && receipt.intent === intent && receipt.schema === 2 &&
    receipt.questionCount === answers.length && Number.isInteger(receipt.score) &&
    receipt.score >= 0 && receipt.score <= answers.length &&
    JSON.stringify(receipt.answers) === JSON.stringify(canonicalSelection(answers));
}

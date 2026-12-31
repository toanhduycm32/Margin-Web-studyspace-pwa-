import { validIntent } from "../shared/quiz-attempt";
// No source text or tokens: account/document/artifact-scoped practice state only.
export type StudySession = { answers: number[][]; orders: number[][]; group: number; subtopic: string; intent?: string; locked?: boolean };
export function studySessionKey(account: string, document: string, artifact: string): string {
  return `margin-study:${encodeURIComponent(account)}:${encodeURIComponent(document)}:${encodeURIComponent(artifact)}`;
}
export function readStudySession(key: string, optionCounts: number[]): StudySession | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(key) || "null");
    if (!value || (value.intent !== undefined && !validIntent(value.intent)) || (value.locked && !value.intent) || !Array.isArray(value.answers) || !Array.isArray(value.orders) ||
      (value.locked && value.answers.length !== optionCounts.length) || value.answers.length > optionCounts.length || value.orders.length !== optionCounts.length ||
      !Number.isInteger(value.group) || value.group < 0 || typeof value.subtopic !== "string") return null;
    if (value.orders.some((order: unknown, i: number) => !Array.isArray(order) || order.length !== optionCounts[i] ||
      new Set(order).size !== order.length || order.some((n) => !Number.isInteger(n) || n < 0 || n >= optionCounts[i]))) return null;
    if (value.answers.some((answer: unknown, i: number) => answer != null && (!Array.isArray(answer) ||
      new Set(answer).size !== answer.length || answer.some((n) => !Number.isInteger(n) || n < 0 || n >= optionCounts[i])))) return null;
    return { ...value, answers: value.answers.map((a: number[] | null) => a || []) };
  } catch { return null; }
}
export function writeStudySession(key: string, value: StudySession): boolean {
  try { sessionStorage.setItem(key, JSON.stringify(value)); return true; } catch { return false; }
}

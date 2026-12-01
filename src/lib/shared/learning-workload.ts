import type { ResponseType } from "./types";
import type { DocumentUnderstandingChunk } from "./document-understanding";

// Allocation is a resource decision, not a claim to enumerate every objective.
// Every substantive transport segment receives a small, mixed study group.
export function sectionQuestionFormats(text: string, excluded = false,
  understanding?: DocumentUnderstandingChunk): ResponseType[] {
  const plain = text.replace(/^Page \d+\n/gm, "").replace(/\[No extractable text\]/g, "").trim();
  if (excluded || plain.length < 80) return [];
  // The size is an execution capacity hint. The model may return fewer useful
  // questions; the student-facing result reports actual coverage and omissions.
  const concepts = understanding?.cues.length || 0;
  const count = Math.max(2, Math.min(4, Math.max(Math.ceil(plain.length / 2500), Math.ceil(concepts / 2))));
  return Array.from({ length: count }, (_, index) => count >= 3 && index === count - 1
    ? "single_best" : index === 1 ? "select_n" : "select_all");
}

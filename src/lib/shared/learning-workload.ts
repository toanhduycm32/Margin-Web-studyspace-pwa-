import type { ResponseType } from "./types";
import type { DocumentUnderstandingChunk } from "./document-understanding";

// Allocation is a response-capacity hint, not a required output count. The
// first full-book receipt found 648 semantic targets but only 242 questions;
// this leaves room for more distinct relationships per substantive segment.
export function sectionQuestionFormats(text: string, excluded = false,
  understanding?: DocumentUnderstandingChunk): ResponseType[] {
  const plain = text.replace(/^Page \d+\n/gm, "").replace(/\[No extractable text\]/g, "").trim();
  if (excluded || plain.length < 80) return [];
  // The size is an execution capacity hint. The model may return fewer useful
  // questions; the student-facing result reports actual coverage and omissions.
  const concepts = understanding?.cues.length || 0;
  const count = Math.max(2, Math.min(6, Math.max(Math.ceil(plain.length / 2000), Math.ceil(concepts / 2))));
  return Array.from({ length: count }, (_, index) => count >= 3 && index === count - 1
    ? "single_best" : index === 1 ? "select_n" : "select_all");
}

import { MAX_CHUNK_REQUEST_BYTES } from "../shared/limits";
import { sourceWindow } from "../shared/source-context";

// A speculative hint must never make an otherwise valid standalone request
// too large. Server eligibility and saved-work checks remain authoritative.
export function withSummaryPeer(body: string, nextBody?: string): string {
  if (!nextBody) return body;
  try {
    const current = JSON.parse(body), next = JSON.parse(nextBody);
    if (current.kind !== "summary" || next.kind !== "summary" || current.section?.id !== next.section?.id) return body;
    const window = sourceWindow(current.text, current.startPage, current.endPage, current.boundaryContext, current.section);
    const peerWindow = sourceWindow(next.text, next.startPage, next.endPage, next.boundaryContext, next.section);
    if (window.text.length + peerWindow.text.length > 50_000) return body;
    const proposed = JSON.stringify({ ...current, selectionPeer: next });
    return new TextEncoder().encode(proposed).byteLength <= MAX_CHUNK_REQUEST_BYTES ? proposed : body;
  } catch { return body; }
}

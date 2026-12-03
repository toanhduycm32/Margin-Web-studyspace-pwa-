import type { TextChunk } from "./extract";

export type SemanticGroup = { index: number; sectionId: string; chunkIndices: number[];
  startPage: number; endPage: number; text: string };
const MAX_SEMANTIC_GROUP_CHARACTERS = 12_000;

function semanticSource(chunk: TextChunk): string {
  const trulyUnreadable = new Set(chunk.emptyPages);
  return chunk.text.replace(/^Page (\d+)\n\[No extractable text\]/gmu, (marker, page: string) =>
    trulyUnreadable.has(Number(page)) ? marker :
      `Page ${page}\n[Excluded from learning input: front matter, self-test or references; not an extraction failure]`);
}

// A semantic unit can contain several API transport parts, but never crosses
// the textbook's lesson boundary. Each source part belongs to exactly one unit.
export function semanticGroups(chunks: TextChunk[]): { groups: SemanticGroup[]; byChunk: Array<number | null> } {
  const groups: SemanticGroup[] = [];
  const byChunk: Array<number | null> = Array(chunks.length).fill(null);
  let current: SemanticGroup | null = null;
  for (const [index, chunk] of chunks.entries()) {
    if (!chunk.section || chunk.section.role === "front_matter" ||
        chunk.text.replace(/^Page \d+\n/gm, "").replace(/\[No extractable text\]/g, "").trim().length < 80) continue;
    const sectionId = chunk.section.id;
    const prepared = semanticSource(chunk);
    if (!current || current.sectionId !== sectionId || current.chunkIndices.length >= 3 ||
        current.text.length + prepared.length + 2 > MAX_SEMANTIC_GROUP_CHARACTERS) {
      current = { index: groups.length, sectionId, chunkIndices: [],
        startPage: chunk.startPage, endPage: chunk.endPage, text: "" };
      groups.push(current);
    }
    current.chunkIndices.push(index);
    current.endPage = chunk.endPage;
    current.text += `${current.text ? "\n\n" : ""}${prepared}`;
    byChunk[index] = current.index;
  }
  return { groups, byChunk };
}

// Spread early work across independent semantic units. This starts several
// understanding calls immediately while completed maps remain source-ordered.
export function semanticWorkOrder(groups: SemanticGroup[], byChunk: Array<number | null>): number[] {
  const order: number[] = [];
  const depth = Math.max(0, ...groups.map((group) => group.chunkIndices.length));
  for (let slot = 0; slot < depth; slot++) {
    for (const group of groups) if (group.chunkIndices[slot] !== undefined) order.push(group.chunkIndices[slot]);
  }
  for (const [index, group] of byChunk.entries()) if (group === null) order.push(index);
  return order;
}

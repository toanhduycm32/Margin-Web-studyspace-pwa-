import { indexDocumentSource } from "./document-source";

export const SOURCE_SPAN_FORMAT = "source-spans-v1" as const;

export type SourceSpan = {
  id: string;
  page: number;
  blockId: string;
  start: number;
  end: number;
  text: string;
};

// Offsets are in the normalized source block, under the operation's exact
// source hash. Keep uninterrupted clauses together even if a line wraps.
function spansWithin(text: string) {
  const ends = [...text.matchAll(/[.!?](?:[”"’)\]]+)?(?=\s+\p{Lu}|$)/gu)]
    .filter((match) => match.index !== undefined && !/\b\d+\.$/u.test(text.slice(0, match.index + 1)))
    .map((match) => match.index! + match[0].length);
  const spans: Array<{ start: number; end: number; text: string }> = [];
  let start = 0;
  for (const end of [...new Set([...ends, text.length])]) {
    const part = text.slice(start, end);
    if (part.trim()) spans.push({ start: start + part.length - part.trimStart().length,
      end: end - (part.length - part.trimEnd().length), text: part.trim() });
    start = end;
  }
  return spans;
}

export function sourceCatalog(source: string, core?: { startPage: number; endPage: number }, includeAdjacent = false) {
  const spans = new Map<string, SourceSpan>();
  const pages = indexDocumentSource(source);
  const blocksInOrder = pages.flatMap((page) => page.blocks);
  const precedingBlock = core ? blocksInOrder.findLastIndex((block) => block.page < core.startPage) : -1;
  const formatted = pages.flatMap((page) => {
    const adjacent = core && (page.page < core.startPage || page.page > core.endPage);
    const blocks = page.blocks.map((block) => {
      const previousPage = core && page.page < core.startPage;
      if (adjacent && !includeAdjacent && (previousPage ? blocksInOrder[precedingBlock]?.id !== block.id ||
          !blocksInOrder[precedingBlock + 1]?.continuesPrevious : !block.continuesPrevious)) return "";
      if (block.kind === "excluded" || block.kind === "unreadable") return block.text;
      const parts = block.kind === "prose" && block.text.length > 320
        ? spansWithin(block.text) : [{ start: 0, end: block.text.length, text: block.text }];
      const indexed = parts.map((part, index) => ({ part, index }));
      const visible = adjacent && !includeAdjacent ? previousPage ? indexed.slice(-2) : indexed.slice(0, 2) : indexed;
      return visible.map(({ part, index }) => {
        const id = parts.length === 1 ? block.id : `${block.id}s${index + 1}`;
        spans.set(id, { id, page: block.page, blockId: block.id, ...part });
        return `[${id}] ${part.text}`;
      }).join("\n");
    }).filter(Boolean);
    return blocks.length ? [`Page ${page.page}\n${blocks.join("\n\n")}`] : [];
  }).join("\n\n");
  const continuations = new Map<string, string>();
  if (includeAdjacent) {
    for (const [index, block] of blocksInOrder.entries()) {
      const previous = blocksInOrder[index - 1];
      if (block.kind !== "prose" || previous?.kind !== "list" || block.page !== previous.page ||
          block.firstLine !== previous.lastLine + 1 || /[.!?:;。]["”’')\]]*$/u.test(previous.text) ||
          !/^\p{Ll}/u.test(block.text) || !spans.has(previous.id)) continue;
      const firstSpan = spans.has(block.id) ? block.id : `${block.id}s1`;
      if (!spans.has(firstSpan)) continue;
      continuations.set(previous.id, firstSpan);
      continuations.set(firstSpan, previous.id);
    }
  }
  return { formatted, spans, continuations };
}

export function exactSourceIds(catalog: ReturnType<typeof sourceCatalog>) {
  const keys = [...catalog.spans.keys()];
  const indices = new Map(keys.map((id, index) => [id, index]));
  return (value: unknown) => (Array.isArray(value) ? value : [value]).flatMap((reference) => {
    if (typeof reference !== "string") return [reference];
    const id = reference.trim().replace(/^\[([^\[\]]+)\]$/u, "$1");
    if (catalog.spans.has(id)) return [id];
    // A repeated block prefix can be elided only between two explicit span
    // numbers. Both expanded endpoints still need the original visibility checks.
    const explicit = id.replace(/^(p\d+b\d+)(s\d+)\s*[-–]\s*(s\d+)$/u, "$1$2-$1$3");
    const range = /^(p\d+b\d+(?:s\d+)?)\s*[-–]\s*(p\d+b\d+(?:s\d+)?)$/u.exec(explicit);
    const first = range ? indices.get(range[1]) : undefined;
    const last = range ? indices.get(range[2]) : undefined;
    // Only a short, ordered range on one page is an unambiguous reference to
    // the exact visible spans. Leave invalid IDs for the normalizers to reject.
    if (range && first !== undefined && last !== undefined && first <= last && last - first < 8 &&
        catalog.spans.get(range[1])!.page === catalog.spans.get(range[2])!.page) return keys.slice(first, last + 1);
    return [id];
  });
}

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

export function sourceCatalog(source: string, core?: { startPage: number; endPage: number }) {
  const spans = new Map<string, SourceSpan>();
  const pages = indexDocumentSource(source);
  const blocksInOrder = pages.flatMap((page) => page.blocks);
  const precedingBlock = core ? blocksInOrder.findLastIndex((block) => block.page < core.startPage) : -1;
  const formatted = pages.flatMap((page) => {
    const adjacent = core && (page.page < core.startPage || page.page > core.endPage);
    const blocks = page.blocks.map((block) => {
      const previousPage = core && page.page < core.startPage;
      if (adjacent && (previousPage ? blocksInOrder[precedingBlock]?.id !== block.id ||
          !blocksInOrder[precedingBlock + 1]?.continuesPrevious : !block.continuesPrevious)) return "";
      if (block.kind === "excluded" || block.kind === "unreadable") return block.text;
      const parts = block.kind === "prose" && block.text.length > 320
        ? spansWithin(block.text) : [{ start: 0, end: block.text.length, text: block.text }];
      const indexed = parts.map((part, index) => ({ part, index }));
      const visible = adjacent ? previousPage ? indexed.slice(-2) : indexed.slice(0, 2) : indexed;
      return visible.map(({ part, index }) => {
        const id = parts.length === 1 ? block.id : `${block.id}s${index + 1}`;
        spans.set(id, { id, page: block.page, blockId: block.id, ...part });
        return `[${id}] ${part.text}`;
      }).join("\n");
    }).filter(Boolean);
    return blocks.length ? [`Page ${page.page}\n${blocks.join("\n\n")}`] : [];
  }).join("\n\n");
  return { formatted, spans };
}

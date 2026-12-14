export type SourceBlock = { id: string; page: number; ordinal: number; text: string;
  firstLine: number; lastLine: number;
  kind: "heading" | "list" | "caption" | "table_text" | "prose" | "excluded" | "unreadable";
  continuesPrevious: boolean };
export type SourcePage = { page: number; text: string; blocks: SourceBlock[] };

// IDs describe normalized extraction positions within an operation's PDF
// checksum. A block is a text span, not a visual bounding box or table cell.
export function indexDocumentSource(source: string): SourcePage[] {
  const markers = [...source.matchAll(/^Page (\d+)\n/gm)];
  let previous: SourceBlock | undefined;
  let pageLine = source.slice(0, markers[0]?.index ?? 0).split("\n").length - 1;
  return markers.map((marker, index) => {
    const page = Number(marker[1]);
    const rawText = source.slice(marker.index + marker[0].length, markers[index + 1]?.index);
    const lines = rawText.split("\n");
    const firstPageLine = pageLine + 1;
    pageLine += lines.length;
    const blocks: SourceBlock[] = [];
    let prose: string[] = [];
    let proseStart = 0;
    const add = (value: string, kind: SourceBlock["kind"], firstLine: number, lastLine = firstLine) => {
      const ordinal = blocks.length + 1;
      const block: SourceBlock = { id: `p${page}b${ordinal}`, page, ordinal, text: value, kind, firstLine, lastLine,
        continuesPrevious: kind === "prose" && ordinal === 1 && previous?.page === page - 1 &&
          previous.kind === "prose" && !/[.!?:;。]\s*$/u.test(previous.text) && /^\p{Ll}/u.test(value) };
      blocks.push(block);
      previous = block;
    };
    const flush = () => { if (prose.length) { add(prose.join("\n"), "prose", proseStart, proseStart + prose.length - 1); prose = []; } };
    for (const [row, raw] of lines.entries()) {
      const lineIndex = firstPageLine + row;
      const line = raw.trim();
      if (!line) { flush(); continue; }
      const kind = /^\[Excluded from learning input/iu.test(line) ? "excluded" :
        /^\[No extractable text\]/iu.test(line) ? "unreadable" :
        /^(?:hình|figure)\s*\d/iu.test(line) ? "caption" :
        /^(?:bảng|table)\s*\d/iu.test(line) || line.includes(" │ ") ? "table_text" :
        (/^(?:chương|bài|phần|chapter)\s+\d/iu.test(line) || /^\d+(?:\.\d+)+\.?\s+\p{Lu}/u.test(line)) &&
          line.length <= 120 && !/[.!?]$/u.test(line) ? "heading" :
        /^(?:[-•–]|\d+[.)]|[a-z][.)])\s+/iu.test(line) ? "list" : "prose";
      if (kind !== "prose") { flush(); add(line, kind, lineIndex); }
      else { if (!prose.length) proseStart = lineIndex; prose.push(line); }
    }
    flush();
    return { page, text: rawText.trim(), blocks };
  });
}

export const normalizeSourceQuote = (text: string) => text.normalize("NFC").replace(/\s+/gu, " ").trim();

export function locateSourceQuote(pages: SourcePage[], page: number, excerpt: string): string[] {
  const row = pages.find((item) => item.page === page);
  const normalized = normalizeSourceQuote(excerpt);
  if (!normalized || !row) return [];
  let offset = 0;
  const parts = row.blocks.map((block) => {
    const text = normalizeSourceQuote(block.text);
    const part = { block, text, start: offset, end: offset + text.length };
    offset = part.end + 1;
    return part;
  });
  const start = parts.map(({ text }) => text).join(" ").indexOf(normalized);
  if (start < 0) return [];
  const owners = parts.filter((part) => part.start < start + normalized.length && part.end > start);
  return owners.some(({ block }) => block.kind === "excluded" || block.kind === "unreadable")
    ? [] : owners.map(({ block }) => block.id);
}

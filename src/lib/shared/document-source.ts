export type SourceBlock = { id: string; page: number; ordinal: number; text: string;
  kind: "heading" | "list" | "caption" | "table_text" | "prose" | "excluded" | "unreadable";
  continuesPrevious: boolean };
export type SourcePage = { page: number; text: string; blocks: SourceBlock[] };

// IDs describe normalized extraction positions within an operation's PDF
// checksum. A block is a text span, not a visual bounding box or table cell.
export function indexDocumentSource(source: string): SourcePage[] {
  const markers = [...source.matchAll(/^Page (\d+)\n/gm)];
  let previous: SourceBlock | undefined;
  return markers.map((marker, index) => {
    const page = Number(marker[1]);
    const text = source.slice(marker.index + marker[0].length, markers[index + 1]?.index).trim();
    const blocks: SourceBlock[] = [];
    let prose: string[] = [];
    const add = (value: string, kind: SourceBlock["kind"]) => {
      const ordinal = blocks.length + 1;
      const block: SourceBlock = { id: `p${page}b${ordinal}`, page, ordinal, text: value, kind,
        continuesPrevious: kind === "prose" && ordinal === 1 && previous?.page === page - 1 &&
          previous.kind === "prose" && !/[.!?:;。]\s*$/u.test(previous.text) && /^\p{Ll}/u.test(value) };
      blocks.push(block);
      previous = block;
    };
    const flush = () => { if (prose.length) { add(prose.join("\n"), "prose"); prose = []; } };
    for (const raw of text.split("\n")) {
      const line = raw.trim();
      if (!line) { flush(); continue; }
      const kind = /^\[Excluded from learning input/iu.test(line) ? "excluded" :
        /^\[No extractable text\]/iu.test(line) ? "unreadable" :
        /^(?:hình|figure)\s*\d/iu.test(line) ? "caption" :
        /^(?:bảng|table)\s*\d/iu.test(line) ? "table_text" :
        (/^(?:chương|bài|phần|chapter)\s+\d/iu.test(line) || /^\d+(?:\.\d+)+\.?\s+\p{Lu}/u.test(line)) &&
          line.length <= 120 && !/[.!?]$/u.test(line) ? "heading" :
        /^(?:[-•–]|\d+[.)]|[a-z][.)])\s+/iu.test(line) ? "list" : "prose";
      if (kind !== "prose") { flush(); add(line, kind); }
      else prose.push(line);
    }
    flush();
    return { page, text, blocks };
  });
}

export const normalizeSourceQuote = (text: string) => text.normalize("NFC").replace(/\s+/gu, " ").trim();

export function locateSourceQuote(pages: SourcePage[], page: number, excerpt: string): string[] {
  const row = pages.find((item) => item.page === page);
  const normalized = normalizeSourceQuote(excerpt);
  if (!normalized || !row || !normalizeSourceQuote(row.text).includes(normalized)) return [];
  const direct = row.blocks.find((block) => normalizeSourceQuote(block.text).includes(normalized));
  if (direct) return [direct.id];
  // A verified excerpt may span a heading, line or paragraph boundary.
  for (let first = 0; first < row.blocks.length; first++) {
    for (let last = first + 1; last < Math.min(row.blocks.length, first + 5); last++) {
      const range = row.blocks.slice(first, last + 1);
      if (normalizeSourceQuote(range.map((item) => item.text).join(" ")).includes(normalized))
        return range.map((item) => item.id);
    }
  }
  return row.blocks.map((block) => block.id);
}

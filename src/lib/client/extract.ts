import type { PDFDocumentProxy } from "pdfjs-dist";
import type { DocumentSection } from "@/lib/shared/types";
import { readablePageText, sourceWindow, type BoundaryContext } from "@/lib/shared/source-context";

export type TextPage = {
  page: number; text: string;
  /** Only set when every nonblank glyph is in a narrow page margin. */
  marginOnly?: true;
  /** Rebuild old checkpoint identities only on pages whose layout changed. */
  legacyText?: string;
};
export type TextChunk = { startPage: number; endPage: number; text: string; emptyPages: number[]; section?: DocumentSection; boundaryContext?: BoundaryContext };

// Vietnamese text needs substantially more output tokens than English. Keep each
// transport segment small while retaining the original lesson as its owning section.
export const MAX_CHUNK_CHARACTERS = 45_000;
const TARGET_CHUNK_CHARACTERS = 6_000;
export const MAX_CHUNKS = 160;

type PdfTextItems = Awaited<ReturnType<Awaited<ReturnType<PDFDocumentProxy["getPage"]>>["getTextContent"]>>["items"];
type PositionedLine = { items: PdfTextItems; x: number; right: number; y: number; text: string };

function looksTabular(cells: PositionedLine[], caption: boolean): boolean {
  const prose = (cell: PositionedLine) => /[.!?]$/u.test(cell.text);
  if (caption) return !cells.every(prose);
  const [label, ...values] = cells;
  return label.text.length <= 64 && !prose(label) && values.some(cell =>
    cell.text.length <= 64 && !prose(cell) && /\d/u.test(cell.text.replace(/^\d+[.)]\s+/u, "")));
}

// A gutter alone cannot tell a table from independent prose. Demand a run of
// aligned cells and either a caption or compact labels paired with quantities.
// Keep the remaining lines in page order, including a heading above the table.
function tabularRows(lines: PositionedLine[], view: number[]): PdfTextItems | undefined {
  if (lines.length < 4) return;
  const width = view[2] - view[0];
  const rows: PositionedLine[][] = [];
  for (const line of [...lines].sort((a, b) => b.y - a.y || a.x - b.x)) {
    const last = rows.at(-1);
    if (last && Math.abs(last[0].y - line.y) <= 2) last.push(line);
    else rows.push([line]);
  }
  const paired = new Set<PositionedLine[]>();
  for (let start = 0; start < rows.length;) {
    const first = rows[start].sort((a, b) => a.x - b.x);
    if (first.length < 2) { start++; continue; }
    let end = start;
    while (end < rows.length && rows[end].length === first.length) {
      const row = rows[end].sort((a, b) => a.x - b.x);
      if (row.some((cell, i) => Math.abs(cell.x - first[i].x) > width * 0.025 ||
        i > 0 && cell.x - row[i - 1].right < width * 0.04)) break;
      end++;
    }
    const caption = /^(?:bảng|table)(?:\s|\d|[.:])/iu.test(rows[start - 1]?.[0].text ?? "");
    // A page can shift from a table into two-column discussion with the same
    // gutter. Stop at prose and do not treat a list's ordinal as a measurement.
    let run = start;
    for (let i = start; i <= end; i++) {
      if (i < end && looksTabular(rows[i], caption)) continue;
      if (i - run >= 2) {
        if (run === start + 1 && first.every(cell => cell.text.length <= 48 && !/[.!?]$/u.test(cell.text))) paired.add(first);
        for (let j = run; j < i; j++) paired.add(rows[j]);
      }
      run = i + 1;
    }
    start = Math.max(start + 1, end);
  }
  if (!paired.size) return;
  const output: PdfTextItems = [];
  let prose: PdfTextItems = [];
  const flush = () => {
    if (prose.length) output.push(...orderTwoColumnText(prose, view, false));
    prose = [];
  };
  for (const row of rows) {
    if (!paired.has(row)) {
      for (const line of row) prose.push(...line.items);
      continue;
    }
    flush();
    for (const [i, line] of row.entries()) {
      const last = line.items.at(-1)!;
      if (!("str" in last)) continue;
      const end = i === row.length - 1;
      output.push(...line.items.slice(0, -1), { ...last, hasEOL: end });
      if (!end) output.push({ ...last, str: " │ ", hasEOL: false });
    }
  }
  flush();
  return output;
}

// PDF content-stream order is not reading order. Reorder only when two clear
// text columns have a gutter and their shared headings/footers stay outside
// the column body. Ambiguous layouts retain the original stream order.
export function orderTwoColumnText(items: PdfTextItems, view: number[], preserveTables = true): PdfTextItems {
  const [left, , right] = view;
  const width = right - left;
  if (!(width > 0)) return items;
  const lines: PositionedLine[] = [];
  let current: PdfTextItems = [];
  let invalid = false;
  const addLine = (part: PdfTextItems) => {
    const positioned = part.filter((item) => "str" in item && Array.isArray(item.transform) &&
      Number.isFinite(item.transform[4]) && Number.isFinite(item.width));
    if (positioned.length !== part.length) { invalid = true; return; }
    const x = Math.min(...positioned.map((item) => "str" in item ? item.transform[4] : Infinity));
    const end = Math.max(...positioned.map((item) => "str" in item ? item.transform[4] + item.width : -Infinity));
    const y = positioned.reduce((sum, item) => sum + ("str" in item ? item.transform[5] : 0), 0) / positioned.length;
    const text = positioned.map((item) => "str" in item ? item.str : "").join("").trim();
    lines.push({ items: part, x, right: end, y, text });
  };
  const withEol = (part: PdfTextItems): PdfTextItems => part.map((item, index) =>
    index === part.length - 1 && "str" in item ? { ...item, hasEOL: true } : item) as PdfTextItems;
  const flush = () => {
    if (!current.length) return;
    // PDF.js can merge both visual columns into one line and insert a wide
    // synthetic space. Split at that measured gutter before ordering lines.
    const separator = current.findIndex((item) => "str" in item && !item.str.trim() &&
      Array.isArray(item.transform) && item.width >= width * 0.06 &&
      item.transform[4] < (left + right) / 2 && item.transform[4] + item.width > (left + right) / 2);
    if (separator > 0 && separator < current.length - 1) {
      addLine(withEol(current.slice(0, separator)));
      addLine(withEol(current.slice(separator + 1)));
    } else addLine(current);
    current = [];
  };
  for (const item of items) { current.push(item); if ("str" in item && item.hasEOL) flush(); }
  flush();
  if (invalid || !lines.length || lines.some((line) => !Number.isFinite(line.x) || !Number.isFinite(line.y) || !line.text)) return items;
  const table = preserveTables && tabularRows(lines, view);
  if (table) return table;
  const midpoint = (left + right) / 2, margin = width * 0.025;
  const leftLines = lines.filter((line) => line.right < midpoint - margin && line.text.length >= 15);
  const rightLines = lines.filter((line) => line.x > midpoint + margin && line.text.length >= 15);
  if (leftLines.length < 4 || rightLines.length < 4 ||
      Math.min(...rightLines.map((line) => line.x)) - Math.max(...leftLines.map((line) => line.right)) < width * 0.04) return items;
  const top = Math.min(Math.max(...leftLines.map((line) => line.y)), Math.max(...rightLines.map((line) => line.y)));
  const bottom = Math.max(Math.min(...leftLines.map((line) => line.y)), Math.min(...rightLines.map((line) => line.y)));
  if (top - bottom < width * 0.08) return items;
  const header: typeof lines = [], footer: typeof lines = [], leftBody: typeof lines = [], rightBody: typeof lines = [];
  for (const line of lines) {
    if (line.y > top + 2) header.push(line);
    else if (line.y < bottom - 2) footer.push(line);
    else if (line.right < midpoint - margin) leftBody.push(line);
    else if (line.x > midpoint + margin) rightBody.push(line);
    else return items;
  }
  const byPage = (a: typeof lines[number], b: typeof lines[number]) => b.y - a.y || a.x - b.x;
  return [...header.sort(byPage), ...leftBody.sort(byPage), ...rightBody.sort(byPage), ...footer.sort(byPage)]
    .flatMap((line) => line.items) as PdfTextItems;
}

export function extractPageText(items: PdfTextItems, view?: number[], physical = false): string {
  if (view) items = orderTwoColumnText(items, view);
  const lines: string[] = [];
  let line = "";
  let previous: { left: number; right: number; y: number; size: number; zeroAccent: boolean } | null = null;
  for (let index = 0; index < items.length; index++) {
    const item = items[index];
    if (!("str" in item)) continue;
    // Broken PDF font maps can emit NUL for an undecodable glyph. Symbol-font
    // U+F064 is delta in the observed A-delta nerve label. Keep other unknown
    // glyphs visible rather than guessing medical notation.
    const piece = item.str.replace(/\u0000/gu, "�").replace(/\uF064/gu, "δ").replace(/[\t ]+/g, " ");
    const coordinates = Array.isArray(item.transform) && Number.isFinite(item.width);
    // Some embedded fonts report a composed Vietnamese vowel as zero width.
    // PDF.js then emits a synthetic space occupying that same glyph's advance.
    if (piece === " " && coordinates && previous?.zeroAccent && !item.hasEOL &&
        item.transform[4] <= previous.left + previous.size * 0.12 &&
        item.transform[4] + item.width >= previous.left - previous.size * 0.12 &&
        item.transform[4] + item.width <= previous.right + previous.size * 0.12) {
      previous.right = Math.max(previous.right, item.transform[4] + item.width);
      continue;
    }
    // A font-specific split can also detach the final g of "răng". The
    // preceding fragment is not a standalone Vietnamese word in this context.
    const finalG = items[index + 1];
    if (piece === " " && coordinates && !item.hasEOL && /(?:^|\W)răn$/u.test(line.normalize("NFC")) &&
        finalG && "str" in finalG && finalG.str === "g" && Array.isArray(finalG.transform) &&
        item.width > Math.abs(finalG.transform[0]) * 0.38) {
      if (previous) previous.right = Math.max(previous.right, item.transform[4] + item.width);
      continue;
    }
    // Some Vietnamese font maps insert a synthetic space before a separately
    // encoded accented vowel. It can be narrow after an initial consonant or
    // wide inside a short syllable. Keep actual word breaks like "trong ống".
    const next = items[index + 1], after = items[index + 2];
    const fragment = /(?:^|[^\p{L}\p{M}])(\p{L}{1,3})$/u.exec(line.normalize("NFC"))?.[1];
    const fragmentLower = fragment?.toLocaleLowerCase("vi");
    const initialConsonant = !!fragmentLower && /^(?:[bcdfghjklmnpqrstvxđ]|th|ch|ng|nh|ph|kh|gh|tr|qu|gi|bi|chi|nhi)$/u.test(fragmentLower);
    const clusterVowel = !!fragmentLower && /^(?:th|ch|ng|nh|ph|kh|gh|tr|qu|gi)$/u.test(fragmentLower) &&
      next && "str" in next && /^[aeiouy]/u.test(next.str.normalize("NFD"));
    if (piece === " " && coordinates && !item.hasEOL && next &&
        "str" in next && Array.isArray(next.transform) && fragment &&
        !/[\u0300\u0301\u0303\u0309\u0323]/u.test(fragment.normalize("NFD")) &&
        (clusterVowel && item.width > Math.abs(next.transform[0]) * 0.38 ||
          /^\p{L}\p{M}*$/u.test(next.str) && /\p{M}/u.test(next.str.normalize("NFD")) &&
          (initialConsonant || item.width > Math.abs(next.transform[0]) * 0.38 &&
            after && "str" in after && /^\p{L}/u.test(after.str)))) {
      if (previous) previous.right = Math.max(previous.right, item.transform[4] + item.width);
      continue;
    }
    const gap = coordinates && previous ? item.transform[4] - previous.right : Infinity;
    const following = items[index + 1];
    const zeroAccentAhead = coordinates && item.width === 0 && /^\p{L}\p{M}+$/u.test(piece) &&
      following && "str" in following && following.str === " " && Array.isArray(following.transform) &&
      following.transform[4] <= item.transform[4] + Math.abs(item.transform[0]) * 0.12 &&
      following.transform[4] + following.width >= item.transform[4] - Math.abs(item.transform[0]) * 0.12;
    const fragmentBeforeAccent = /(?:^|[^\p{L}\p{M}])(\p{L}{1,3})$/u.exec(line.normalize("NFC"))?.[1];
    const consonantBeforeAccent = !!fragmentBeforeAccent &&
      /^(?:[bcdfghjklmnpqrstvxđ]|th|ch|ng|nh|ph|kh|gh|tr|qu|gi|bi|chi|nhi)$/u.test(fragmentBeforeAccent.toLocaleLowerCase("vi"));
    const joinedAccent = zeroAccentAhead && previous && /\p{L}$/u.test(line) &&
      (gap <= previous.size * 0.55 || consonantBeforeAccent && gap <= previous.size * 1.6);
    const separated = !joinedAccent && (!coordinates || !previous || gap > Math.max(0.6, previous.size * 0.13));
    // A Vietnamese syllable may be split across font runs at each accented glyph.
    // Respect actual spaces and geometry; inserting a space per item corrupts words.
    if (piece) line += `${line && separated && !/\s$/.test(line) && !/^\s/.test(piece) ? " " : ""}${piece}`;
    if (coordinates && piece) {
      const size = Math.abs(item.transform[0]) || 12;
      const zeroAccent = item.width === 0 && /^\s?\p{L}\p{M}+$/u.test(piece);
      const glyphAdvance = /^[A-Z]/u.test(piece.normalize("NFD")) ? 0.72 : 0.5;
      previous = { left: item.transform[4], right: item.transform[4] + (zeroAccent ? size * glyphAdvance : item.width),
        y: item.transform[5], size, zeroAccent };
    }
    if (item.hasEOL) { if (physical || line.trim()) lines.push(physical ? line : line.trim().normalize("NFC")); line = ""; previous = null; }
  }
  if (line.trim() || physical && line) lines.push(physical ? line : line.trim().normalize("NFC"));
  if (physical) return lines.join("\n");
  // A PDF may draw the centered "MỤC TIÊU" heading last even though it sits
  // above the learning objectives. Restore its reading order before a passage
  // can accidentally join it to the body sentence at the page boundary.
  const objectives = lines.findIndex((text) => /^sau khi học xong\b/iu.test(text));
  const displacedHeading = lines.findIndex((text, index) => index > objectives && /^mục tiêu(?: học tập)?$/iu.test(text));
  if (objectives >= 0 && displacedHeading > objectives) {
    const [heading] = lines.splice(displacedHeading, 1);
    lines.splice(objectives, 0, heading);
  }
  return lines.join("\n");
}

// Remove an isolated page number only in the outer page margin, away from body
// text. Numbers in the body, tables, doses and lists are deliberately retained.
export function withoutMarginPageNumbers(items: PdfTextItems, view: number[]): PdfTextItems {
  const [left, bottom, right, top] = view;
  const height = top - bottom, width = right - left;
  if (!(height > 0 && width > 0)) return items;
  return items.filter((item) => {
    if (!("str" in item) || !/^\s*\d{1,4}\s*$/u.test(item.str) || !Array.isArray(item.transform)) return true;
    const x = item.transform[4], y = item.transform[5];
    const margin = y < bottom + height * 0.065 || y > top - height * 0.035;
    const centered = Math.abs(x + item.width / 2 - (left + right) / 2) < width * 0.18;
    const alone = !items.some((other) => other !== item && "str" in other && other.str.trim() &&
      Array.isArray(other.transform) && Math.abs(other.transform[5] - y) < Math.abs(item.transform[0]) * 0.5);
    return !(margin && centered && alone);
  });
}

function appendPage(chunks: TextChunk[], current: TextChunk | null, page: TextPage): TextChunk {
  const readable = readablePageText(page.text);
  const part = `Page ${page.page}\n${readable || "[No extractable text]"}`;
  if (part.length > MAX_CHUNK_CHARACTERS) throw new Error(`Page ${page.page} contains too much text to process safely.`);
  if (current && current.text.length + part.length + 2 > TARGET_CHUNK_CHARACTERS) {
    chunks.push(current); current = null;
  }
  if (!current) {
    if (chunks.length >= MAX_CHUNKS) throw new Error("This PDF exceeds the current whole-document processing capacity. No partial artifact was created.");
    current = { startPage: page.page, endPage: page.page, text: "", emptyPages: [] };
  }
  current.endPage = page.page;
  current.text += `${current.text ? "\n\n" : ""}${part}`;
  if (!readable) current.emptyPages.push(page.page);
  return current;
}

export function partitionPages(pages: TextPage[]): TextChunk[] {
  if (!pages.length || pages.length > 5000) throw new Error("PDF page count is unsupported.");
  const chunks: TextChunk[] = [];
  let current: TextChunk | null = null;
  for (let index = 0; index < pages.length; index++) {
    const page = pages[index];
    if (page.page !== index + 1) throw new Error("PDF page extraction is incomplete.");
    current = appendPage(chunks, current, page);
  }
  if (current) chunks.push(current);
  return chunks;
}

export function partitionSectionPages(pages: TextPage[], sections: DocumentSection[]): TextChunk[] {
  if (!sections.length || sections[0].startPage !== 1 || sections.at(-1)?.endPage !== pages.length) {
    throw new Error("Document section coverage is incomplete.");
  }
  const chunks: TextChunk[] = [];
  let current: TextChunk | null = null;
  let sectionIndex = 0;
  for (const page of pages) {
    while (page.page > sections[sectionIndex].endPage) {
      if (current) chunks.push(current);
      current = null; sectionIndex++;
    }
    const section = sections[sectionIndex];
    if (page.page < section.startPage || page.page > section.endPage) throw new Error("Document section coverage is inconsistent.");
    const next = appendPage(chunks, current, page);
    next.section = section;
    current = next;
  }
  if (current) chunks.push(current);
  if (chunks.length > MAX_CHUNKS) throw new Error("This PDF has too many processing segments. No partial artifact was created.");
  for (const chunk of chunks) {
    const section = chunk.section!;
    const context: BoundaryContext = {};
    if (chunk.startPage > section.startPage) context.before = { page: chunk.startPage - 1,
      text: readablePageText(pages[chunk.startPage - 2].text) };
    if (chunk.endPage < section.endPage) context.after = { page: chunk.endPage + 1,
      text: readablePageText(pages[chunk.endPage].text) };
    if (context.before || context.after) {
      sourceWindow(chunk.text, chunk.startPage, chunk.endPage, context, section);
      chunk.boundaryContext = context;
    }
  }
  return chunks;
}

export async function extractTextPages(pdf: PDFDocumentProxy, onProgress: (page: number, total: number) => void,
  signal?: AbortSignal, physical = false): Promise<TextPage[]> {
  if (pdf.numPages < 1 || pdf.numPages > 5000) throw new Error("This PDF's page count is unsupported.");
  const pages: TextPage[] = [];
  for (let number = 1; number <= pdf.numPages; number++) {
    if (signal?.aborted) throw new Error("Processing stopped.");
    try {
      const pdfPage = await pdf.getPage(number);
      const view = pdfPage.view;
      const items = withoutMarginPageNumbers((await pdfPage.getTextContent()).items, view);
      const text = extractPageText(items, view, physical);
      const page: TextPage = { page: number, text };
      if (!physical && text.includes(" │ ")) {
        const legacy = extractPageText(orderTwoColumnText(items, view, false));
        if (legacy !== text) page.legacyText = legacy;
      }
      const [, bottom, , top] = view;
      if (text && text.length <= 64 && top > bottom && items.every((item) => {
        if (!("str" in item) || !item.str.trim()) return true;
        const y = (item.transform?.[5] - bottom) / (top - bottom);
        return y >= 0 && y <= 0.065 || y >= 0.965 && y <= 1;
      })) page.marginOnly = true;
      pages.push(page);
    } catch { throw new Error(`Text extraction failed on page ${number}. No partial resource was saved.`); }
    onProgress(number, pdf.numPages);
    if (number % 4 === 0) await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
  return pages;
}

export async function extractWholePdf(pdf: PDFDocumentProxy, onProgress: (page: number, total: number) => void,
  signal?: AbortSignal): Promise<TextChunk[]> {
  return partitionPages(await extractTextPages(pdf, onProgress, signal));
}

import type { PDFDocumentProxy } from "pdfjs-dist";
import type { DocumentSection } from "@/lib/shared/types";
import { readablePageText, sourceWindow, type BoundaryContext } from "@/lib/shared/source-context";

export type TextPage = { page: number; text: string };
export type TextChunk = { startPage: number; endPage: number; text: string; emptyPages: number[]; section?: DocumentSection; boundaryContext?: BoundaryContext };

// Vietnamese text needs substantially more output tokens than English. Keep each
// transport segment small while retaining the original lesson as its owning section.
export const MAX_CHUNK_CHARACTERS = 45_000;
const TARGET_CHUNK_CHARACTERS = 9_000;
export const MAX_CHUNKS = 160;

type PdfTextItems = Awaited<ReturnType<Awaited<ReturnType<PDFDocumentProxy["getPage"]>>["getTextContent"]>>["items"];

export function extractPageText(items: PdfTextItems): string {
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
    if (item.hasEOL) { if (line.trim()) lines.push(line.trim().normalize("NFC")); line = ""; previous = null; }
  }
  if (line.trim()) lines.push(line.trim().normalize("NFC"));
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
  signal?: AbortSignal): Promise<TextPage[]> {
  if (pdf.numPages < 1 || pdf.numPages > 5000) throw new Error("This PDF's page count is unsupported.");
  const pages: TextPage[] = [];
  for (let number = 1; number <= pdf.numPages; number++) {
    if (signal?.aborted) throw new Error("Processing stopped.");
    let text: string;
    try {
      const pdfPage = await pdf.getPage(number);
      text = extractPageText(withoutMarginPageNumbers((await pdfPage.getTextContent()).items, pdfPage.view));
    } catch { throw new Error(`Text extraction failed on page ${number}. No partial resource was saved.`); }
    pages.push({ page: number, text });
    onProgress(number, pdf.numPages);
    if (number % 4 === 0) await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
  return pages;
}

export async function extractWholePdf(pdf: PDFDocumentProxy, onProgress: (page: number, total: number) => void,
  signal?: AbortSignal): Promise<TextChunk[]> {
  return partitionPages(await extractTextPages(pdf, onProgress, signal));
}

import type { DocumentSection } from "./types";

export type SourceContextPage = { page: number; text: string };
export type BoundaryContext = { before?: SourceContextPage; after?: SourceContextPage };
export type SourceWindow = {
  text: string;
  coreText: string;
  ownedStart: number;
  ownedEnd: number;
  startPage: number;
  endPage: number;
  coreStartPage: number;
  coreEndPage: number;
  hasContext: boolean;
};
export const MAX_SOURCE_WINDOW_CHARACTERS = 50_000;

export function readablePageText(text: string, preserveParagraphs = false): string {
  const lines = text.replace(/\r\n?/g, "\n").split("\n").map((line) => line.replace(/[\t ]+/g, " ").trim());
  return preserveParagraphs ? lines.join("\n").trim().replace(/\n{3,}/gu, "\n\n") : lines.filter(Boolean).join("\n");
}

// Core coverage is immutable. Adjacent pages are support, never extra work units.
// The client supplies extracted text under the same trust boundary as core text;
// this validates placement and delimiters, not authenticity against PDF bytes.
export function sourceWindow(coreText: string, startPage: number, endPage: number,
  context?: BoundaryContext, section?: Pick<DocumentSection, "startPage" | "endPage">, preserveParagraphs = false): SourceWindow {
  const base = { coreText, coreStartPage: startPage, coreEndPage: endPage };
  if (context === undefined) return { ...base, text: coreText, ownedStart: 0, ownedEnd: coreText.length,
    startPage, endPage, hasContext: false };
  if (!context || typeof context !== "object" || Array.isArray(context) ||
      Object.keys(context).some((key) => key !== "before" && key !== "after") ||
      (!context.before && !context.after) || !section) throw new Error("Invalid neighboring source context.");
  const render = (page: SourceContextPage | undefined, expected: number) => {
    if (page === undefined) return "";
    if (!page || typeof page !== "object" || Array.isArray(page) || Object.keys(page).some((key) => key !== "page" && key !== "text") ||
        page.page !== expected || expected < section.startPage || expected > section.endPage || typeof page.text !== "string" ||
        /(?:^|\n)\s*Page\s+\d+\s*(?:\n|$)/u.test(page.text.replace(/\r\n?/g, "\n")) ||
        /\[Đoạn nguồn khác|\u0000/u.test(page.text)) throw new Error("Neighboring source must be the immediately adjacent page of the same lesson.");
    return `Page ${page.page}\n${readablePageText(page.text, preserveParagraphs) || "[No extractable text]"}`;
  };
  const before = render(context.before, startPage - 1), after = render(context.after, endPage + 1);
  const markers = [...coreText.matchAll(/^Page (\d+)\r?$/gm)].map((match) => Number(match[1]));
  if (markers.length !== endPage - startPage + 1 || markers.some((page, index) => page !== startPage + index) ||
      !coreText.startsWith(`Page ${startPage}\n`)) throw new Error("Core source page identities are inconsistent.");
  const prefix = before ? `${before}\n\n` : "", suffix = after ? `\n\n${after}` : "";
  const text = `${prefix}${coreText}${suffix}`;
  if (text.length > MAX_SOURCE_WINDOW_CHARACTERS) throw new Error("This source segment and its neighboring context exceed the processing capacity. No partial learning resource was created.");
  return { ...base, text, ownedStart: prefix.length, ownedEnd: prefix.length + coreText.length,
    startPage: context.before?.page ?? startPage, endPage: context.after?.page ?? endPage, hasContext: true };
}

export function ownsSourceSpan(window: SourceWindow, start: number, end: number): boolean {
  return start >= window.ownedStart && end <= window.ownedEnd && end > start;
}

export function sourceReferenceRanges(numbers: number[], prefix: "S" | "E"): string {
  const ranges: Array<{ from: number; to: number }> = [];
  for (const number of numbers) {
    const last = ranges.at(-1);
    if (last && number === last.to + 1) last.to = number;
    else ranges.push({ from: number, to: number });
  }
  return ranges.map(({ from, to }) => from === to ? `${prefix}${from}` : `${prefix}${from}–${prefix}${to}`).join(", ");
}

export function sourceOwnershipPrompt(window?: SourceWindow): string {
  if (!window?.hasContext) return "";
  return `\nPhạm vi học tập được giao là các trang PDF ${window.coreStartPage}–${window.coreEndPage}. Các trang ${window.startPage}–${window.endPage} tạo thành cửa sổ nguồn đầy đủ; trang ngoài phạm vi được giao chỉ cung cấp điều kiện, câu dẫn, phần tiếp nối, phân loại hoặc quan hệ bị ngắt ở ranh giới. Không coi chúng là phần học mới cần bao quát. Giữ đầy đủ quan hệ và điều kiện qua ranh giới; không tự bổ sung nội dung ngoài cửa sổ này.`;
}

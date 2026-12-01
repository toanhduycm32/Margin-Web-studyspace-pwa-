// Only source-derived ambiguity is recorded here. The model receives this as
// context, while the reader still gets every usable, signed segment.
export function locatedSummaryLines(source: string, initialPage = 1) {
  const lines: Array<{ text: string; page: number; line: number; start: number; end: number }> = [];
  let page = initialPage, line = 0, offset = 0;
  for (const raw of source.split("\n")) {
    const text = raw.trim(), start = offset + Math.max(0, raw.indexOf(text));
    offset += raw.length + 1;
    const marker = /^Page (\d+)$/u.exec(text);
    if (marker) { page = Number(marker[1]); line = 0; }
    else if (text) lines.push({ text, page, line: ++line, start, end: start + text.length });
  }
  return lines;
}

export function summarySourceLines(source: string): string[] {
  return locatedSummaryLines(source).map((line) => line.text);
}

export function summaryHeadingCandidates(source: string): number[] {
  const lines = summarySourceLines(source);
  return lines.flatMap((text, index) => {
    const next = lines[index + 1];
    const objectiveLead = /^(?:mục tiêu(?: học tập)?|sau khi học xong\b.*(?:có khả năng|cần|sẽ)|sau bài học\b.*(?:có thể|cần|sẽ))/iu;
    if (objectiveLead.test(text)) return [];
    const numberedObjective = /^\d{1,2}\.\s+(?:trình bày|nêu|liệt kê|mô tả|phân tích|giải thích|xác định|vận dụng|thực hiện|nhận biết|phân biệt)(?=\s|$)/iu.test(text);
    if (numberedObjective && lines.slice(Math.max(0, index - 9), index).some((line) => objectiveLead.test(line))) return [];
    if (text.length > 120 || next && /^\p{Ll}/u.test(next) && !/[:.!?]$/u.test(text)) return [];
    const numbered = /^(?:[1-9]\d?(?:\.[1-9]\d?){0,3}\.|[a-zđ][.)](?:\s+[.)])?)\s+\p{Lu}/u.test(text);
    const colon = text.length <= 65 && /^\p{Lu}[^.!?]{3,}:$/u.test(text);
    const capitals = text.length <= 80 && /\p{Lu}/u.test(text) && !/\p{Ll}/u.test(text) && !/[.!?:;]$/u.test(text);
    return numbered || colon || capitals ? [index + 1] : [];
  });
}

// A source can repeat one tooth-eruption event with two different point ages.
// Neither value should become a confident teaching claim or answer key.
export function conflictingAgeLines(source: string): number[] {
  const lines = summarySourceLines(source), headings = summaryHeadingCandidates(source);
  const groups = new Map<string, Array<{ line: number; age: string }>>();
  for (const [index, text] of lines.entries()) {
    const match = /^[+•-]\s+(\d{1,2})\s+tuổi\s+(.+)$/iu.exec(text);
    if (!match) continue;
    const heading = headings.filter((number) => number < index + 1).at(-1) || 0;
    const subject = match[2].normalize("NFC").replace(/\s+/gu, " ").trim().toLocaleLowerCase("vi-VN");
    const key = `${heading}:${subject}`;
    groups.set(key, [...(groups.get(key) || []), { line: index + 1, age: match[1] }]);
  }
  return [...new Set([...groups.values()].filter((group) => new Set(group.map((item) => item.age)).size > 1)
    .flatMap((group) => group.map((item) => item.line)))].sort((a, b) => a - b);
}

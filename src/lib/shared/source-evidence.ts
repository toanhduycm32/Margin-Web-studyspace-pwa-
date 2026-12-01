export type SourceEvidenceAnchor = {
  id: string;
  anchorText: string;
  text: string;
  lineIndex: number;
  firstLine: number;
  lastLine: number;
  start: number;
  end: number;
  page?: number;
  marker: boolean;
};

// Legacy E identities belong to the original long lines. Short physical lines
// are still source content: keep them in context and extend a neighbouring
// anchor's exact source span without renumbering saved question references.
export function sourceEvidence(source: string): { anchors: SourceEvidenceAnchor[]; text: string } {
  const anchors: SourceEvidenceAnchor[] = [], rendered: string[] = [];
  let page: number | undefined, offset = 0;
  let previous: SourceEvidenceAnchor | undefined;
  let leading: { start: number; lineIndex: number } | undefined;
  for (const [lineIndex, raw] of source.split("\n").entries()) {
    const line = raw.trim(), start = offset + Math.max(0, raw.indexOf(line)), end = start + line.length;
    offset += raw.length + 1;
    const pageMarker = /^Page (\d+)$/.exec(line);
    const separator = line.startsWith("[Đoạn nguồn khác");
    if (!line || pageMarker || separator) { previous = undefined; leading = undefined; }
    if (pageMarker) page = Number(pageMarker[1]);
    if (line.length >= 8 && !separator) {
      const anchor: SourceEvidenceAnchor = { id: `E${anchors.length + 1}`, anchorText: line, text: "",
        lineIndex, firstLine: leading?.lineIndex ?? lineIndex, lastLine: lineIndex,
        start: leading?.start ?? start, end, page, marker: !!pageMarker };
      anchors.push(anchor);
      rendered.push(`[${anchor.id}] ${raw}`);
      previous = pageMarker ? undefined : anchor;
      leading = undefined;
    } else {
      rendered.push(raw);
      if (!line || pageMarker || separator) continue;
      // A short numbered heading starts the next span, not the preceding claim.
      if (/^\d{1,2}(?:\.\d{1,2}){0,3}\.?\s+\p{L}/u.test(line)) previous = undefined;
      if (previous) { previous.end = end; previous.lastLine = lineIndex; }
      else leading ||= { start, lineIndex };
    }
  }
  for (const anchor of anchors) anchor.text = source.slice(anchor.start, anchor.end);
  // Orphan fragments remain visible even when there is no sufficiently long
  // neighbouring anchor. No invented citation is manufactured for those blocks.
  return { anchors, text: rendered.join("\n") };
}

export type SourceCitationSpan = { start: number; end: number; text: string; page?: number; truncated: boolean };
const sentenceEnd = /[.!?](?:["”’')\]]*)(?=\s|$)/gu;
const heading = (line: string) => /^(?:\d{1,2}(?:\.\d{1,2}){0,3}[.)]?\s+\p{L}|(?:BÀI|CHƯƠNG|PHẦN)\s|Hình\s+\d)/iu.test(line)
  || line.length < 90 && /\p{L}/u.test(line) && line === line.toLocaleUpperCase();
const boundary = (line: string) => !line || /^Page \d+$/.test(line) || line.startsWith("[Đoạn nguồn khác") || heading(line);

// Derive display context without changing the E identity or ownership span used
// by generation. Long physical continuation lines can contain a missing subject,
// negation or condition just as short lines can. Stay on the same page/block and
// stop at sentence boundaries, with explicit bounds for unusually long prose.
export function citationSourceSpans(source: string, anchors: SourceEvidenceAnchor[]): SourceCitationSpan[] {
  let offset = 0;
  const lines = source.split("\n").map((raw) => {
    const line = { text: raw.trim(), start: offset, end: offset + raw.length };
    offset += raw.length + 1;
    return line;
  });
  return anchors.filter((anchor) => !anchor.marker).map((anchor) => {
    if (heading(lines[anchor.lineIndex].text)) return { start: anchor.start, end: anchor.end, text: anchor.text, page: anchor.page, truncated: false };
    let first = anchor.firstLine, last = anchor.lastLine, cappedBefore = false, cappedAfter = false;
    for (let count = 0; first > 0 && !boundary(lines[first - 1].text); count++) {
      if (count >= 12 || anchor.start - lines[first - 1].start > 1500) { cappedBefore = true; break; }
      first--;
    }
    for (let count = 0; last + 1 < lines.length && !boundary(lines[last + 1].text); count++) {
      if (count >= 12 || lines[last + 1].end - anchor.end > 1500) { cappedAfter = true; break; }
      last++;
    }
    const before = source.slice(lines[first].start, anchor.start);
    const previousEnd = [...before.matchAll(sentenceEnd)].at(-1);
    let start = previousEnd ? lines[first].start + previousEnd.index! + previousEnd[0].length : lines[first].start;
    while (start < anchor.start && /\s/u.test(source[start])) start++;
    const within = source.slice(anchor.start, lines[last].end);
    const nextEnd = [...within.matchAll(sentenceEnd)].find((match) => anchor.start + match.index! + match[0].length >= anchor.end);
    const end = nextEnd ? anchor.start + nextEnd.index! + nextEnd[0].length : lines[last].end;
    return { start, end, text: source.slice(start, end), page: anchor.page,
      truncated: (!previousEnd && cappedBefore) || (!nextEnd && (cappedAfter || !/[.!?]["”’')\]]*$/u.test(source.slice(start, end).trim()))) };
  });
}

export function sourcePreview(text: string, limit = 500): { excerpt: string; truncated: boolean } {
  if (text.length <= limit) return { excerpt: text, truncated: false };
  const prefix = text.slice(0, limit);
  const complete = [...prefix.matchAll(sentenceEnd)].at(-1);
  const end = complete ? complete.index! + complete[0].length : Math.max(prefix.lastIndexOf(" "), prefix.lastIndexOf("\n"));
  return { excerpt: text.slice(0, end > 0 ? end : limit).trimEnd(), truncated: true };
}

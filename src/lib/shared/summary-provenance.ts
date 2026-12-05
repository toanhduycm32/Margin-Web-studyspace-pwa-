import type { DocumentSection, MapRecord, SummarySelectionBlock, SummaryStudyBlock, SummaryStudySection } from "./types";

export function assembleStudySummary(sections: DocumentSection[], maps: MapRecord[]): SummaryStudySection[] {
  return sections.filter((section) => section.role !== "front_matter").map((section) => {
    const blocks = new Map<string, SummaryStudyBlock>();
    for (const map of maps) {
      if (map.section?.id !== section.id) continue;
      for (const block of map.summaryBlocks || []) {
        const key = block.text.normalize("NFC").replace(/\s+/gu, " ").trim();
        const previous = blocks.get(key);
        if (!previous) { blocks.set(key, { ...block }); continue; }
        previous.sources = [...new Map([...previous.sources, ...block.sources]
          .map((source) => [source.spanId || source.blockId, source])).values()];
      }
    }
    return { sectionId: section.id, blocks: [...blocks.values()] };
  });
}

export function renderSummaryBlocks(blocks: SummaryStudyBlock[]): string {
  let heading = "";
  const output: string[] = [];
  for (const block of blocks) {
    if (block.heading && block.heading !== heading) {
      output.push(`### ${block.heading}`);
      heading = block.heading;
    }
    output.push(block.text);
  }
  return output.join("\n\n");
}

type Line = { page: number; line: number; text: string };
type Paragraph = { heading: string; lines: Line[]; text: string };
const key = (line: Line) => `${line.page}:${line.line}`;
const ordered = (a: Line, b: Line) => a.page - b.page || a.line - b.line;

// Merge only overlapping selections in one lesson. A union preserves complete
// source relations; cutting a duplicate prefix could leave a sentence fragment.
// Untouched selections retain their verified cosmetic spacing correction.
export function mergeSummarySelections(blocks: SummarySelectionBlock[]): string {
  const paragraphs: Paragraph[] = [];
  const source = new Map<string, string>();
  for (const block of blocks) for (const passage of block.passages) {
    const lines = passage.spans.flatMap((span) => span.lines.map((text, index) => ({
      page: span.page, line: span.fromLine + index, text,
    })));
    for (const line of lines) {
      const previous = source.get(key(line));
      if (previous !== undefined && previous !== line.text) throw new Error("Overlapping summary source identities disagree.");
      source.set(key(line), line.text);
    }
    const selected = new Set(lines.map(key));
    const overlaps = paragraphs.filter((paragraph) => paragraph.lines.some((line) => selected.has(key(line))));
    if (!overlaps.length) { paragraphs.push({ heading: block.heading, lines, text: passage.text }); continue; }
    const union = [...new Map([...overlaps.flatMap((paragraph) => paragraph.lines), ...lines].map((line) => [key(line), line])).values()].sort(ordered);
    const first = [...overlaps, { heading: block.heading, lines }].sort((a, b) => ordered(a.lines[0], b.lines[0]))[0];
    for (const overlap of overlaps) paragraphs.splice(paragraphs.indexOf(overlap), 1);
    paragraphs.push({ heading: first.heading, lines: union, text: union.map((line) => line.text).join("\n") });
  }
  paragraphs.sort((a, b) => ordered(a.lines[0], b.lines[0]));
  const output: string[] = [];
  let previousHeading = "";
  for (const paragraph of paragraphs) {
    if (paragraph.heading && paragraph.heading !== previousHeading) output.push(`### ${paragraph.heading}`);
    output.push(paragraph.text);
    previousHeading = paragraph.heading;
  }
  return output.join("\n\n");
}

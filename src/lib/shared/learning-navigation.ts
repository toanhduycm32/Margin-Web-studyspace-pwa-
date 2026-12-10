import type { DocumentSection, QuizQuestion } from "./types";
import { citationSourceSpans, sourceEvidence, sourcePreview, type SourceCitationSpan } from "./source-evidence";
import { repairVietnameseWordMixups } from "./medical-typography";

// Page links come from cited source anchors. A model-added parenthetical page
// citation is not provenance and can disagree with the actual supporting page.
export function withoutModelPageCitations(text: string): string {
  return text.replace(/\s*\((?:(?:Nguồn|Source)\s*:[^()\n]{0,180}?\b)?PDF\s*(?:tr(?:ang)?\.?\s*)?\d+(?:\s*[–—,\-]\s*\d+)*\)/giu, "").trim();
}

const evidenceReference = String.raw`E[1-9]\d*(?:[ \t]*[-–—][ \t]*E[1-9]\d*)?`;
const evidenceReferences = String.raw`${evidenceReference}(?:[ \t]*(?:[,;]|và)[ \t]*${evidenceReference})*`;
const citationEnding = String.raw`(?=[ \t]*(?:[,;:]|\.(?!\d)|\)|$))`;
const accordingToEvidence = new RegExp(String.raw`(^|[^\p{L}\p{N}_])(Theo)[ \t]+${evidenceReferences}${citationEnding}`, "giu");
const labelledEvidence = new RegExp(String.raw`(^|[^\p{L}\p{N}_])((?:Nguồn|Source)[ \t]*:[ \t]*)${evidenceReferences}${citationEnding}`, "giu");

// A parent block can be absent from the sentence catalog. Never derive a
// clickable page from an unresolved label in a rationale.
const blockLabel = String.raw`p[1-9]\d*b[1-9]\d*(?:s[1-9]\d*)?`;
const blockRange = String.raw`${blockLabel}(?:[ \t]*[-–—][ \t]*${blockLabel})?(?![\p{L}\p{N}_])`;
const namedBlock = new RegExp(String.raw`(?<![\p{L}\p{N}_])(nguồn|theo)[ \t]+${blockRange}`, "giu");
const blockSubject = new RegExp(String.raw`(?<![\p{L}\p{N}_])${blockRange}(?=[ \t]+(?:(?:chỉ|không)[ \t]+)?(?:nêu|ghi|mô tả|cho biết)(?!\p{L}))`, "giu");

// Internal E anchors are meaningful to generation, not reader navigation. Only
// replace explicit citation wording at display time; bare/parenthetical E codes
// may be medical identifiers. Stored answers, excerpts and page links stay intact.
export function displayQuestionExplanation(text: string): string {
  return repairVietnameseWordMixups(text)
    .replace(namedBlock, (_match, word: string) => word.toLowerCase() === "theo" ? word + " tài liệu" : word)
    .replace(blockSubject, (_match, offset: number, input: string) =>
      /(?:^|[.!?])\s*$/u.test(input.slice(0, offset)) ? "Tài liệu" : "tài liệu")
    .replace(accordingToEvidence, (_match, before: string, word: string) =>
      `${before}${word === "Theo" ? "Theo" : "theo"} tài liệu`)
    .replace(labelledEvidence, (_match, before: string, label: string) => `${before}${label}tài liệu PDF`);
}

function sourceSubtopics(lines: string[]): Array<string | undefined> {
  const normalized = lines.map((line) => line.trim().normalize("NFC"));
  const pageMarker = /^Page \d+$/u;
  const titles = normalized.map((line) => {
    const match = /^(\d{1,2}(?:\.\d{1,2}){0,3})(\.)?\s+(\p{Lu}.*)$/u.exec(line);
    // A bare number can be a quantity or time in prose. Numbering alone also
    // cannot distinguish a single-level title from an ordered-list item.
    if (!match || line.length >= 130 || /[.!?;:]$/u.test(line) ||
        !match[1].includes(".") && !match[2]) return undefined;
    return { number: match[1], nested: match[1].includes(".") };
  });
  const previous: number[] = [], next: number[] = [];
  let content = -1;
  for (let index = 0; index < normalized.length; index++) {
    previous[index] = content;
    if (normalized[index] && !pageMarker.test(normalized[index])) content = index;
  }
  content = normalized.length;
  for (let index = normalized.length - 1; index >= 0; index--) {
    next[index] = content;
    if (normalized[index] && !pageMarker.test(normalized[index])) content = index;
  }
  const isHeading = (index: number) => {
    const title = titles[index];
    if (!title) return false;
    const before = normalized[previous[index]], after = normalized[next[index]];
    const priorTitle = titles[previous[index]], followingTitle = titles[next[index]];
    const startsBlock = previous[index] < 0 || !normalized[index - 1] ||
      pageMarker.test(normalized[index - 1]) || /[.!?]$/u.test(before);
    // A decimal measurement inside a wrapped sentence is not a hierarchy.
    // A nested title needs a paragraph boundary or its numbered parent.
    if (title.nested) return startsBlock || !!priorTitle && title.number.startsWith(`${priorTitle.number}.`);
    // Lists can span a page boundary. Look through page markers and blank
    // lines so neither pagination nor an isolated list item invents a heading.
    // Check raw list syntax: a punctuated item is still a list neighbour even
    // though its ending punctuation makes it ineligible as a title.
    const listItem = /^\d{1,2}[.)]\s+\p{L}/u;
    if (before?.endsWith(":") || listItem.test(before) || listItem.test(after)) return false;
    const child = followingTitle?.number.startsWith(`${title.number}.`);
    const hasBody = after && /^\p{Lu}/u.test(after) && !followingTitle;
    return !!child || startsBlock && !!hasBody;
  };
  const objective = /^\d+[.)]?\s+(?:trình bày|nêu|mô tả|liệt kê|giải thích|phân tích|so sánh|vận dụng|xác định|phát hiện)(?=\s|$|[:,.])/iu;
  let inObjectives = false, subtopic: string | undefined;
  return normalized.map((line, index) => {
    // PDF extraction can place the decorative MỤC TIÊU label after the body.
    // Enter an objectives block only when actual objective items follow it.
    if (/mục tiêu|sau khi học.*(?:khả năng|có thể)/iu.test(line) &&
        normalized.slice(index + 1, index + 7).some((next) => objective.test(next))) {
      inObjectives = true; subtopic = undefined;
    }
    if (isHeading(index)) {
      if (!(inObjectives && objective.test(line))) {
        subtopic = line; inObjectives = false;
      }
    }
    return subtopic;
  });
}

export function sourcePlacement(source: string, excerpt: string, start: number, end: number, evidence?: string) {
  if (evidence) {
    // Use the cited line identities, not the first matching text: textbooks repeat
    // headings and clinical phrases, sometimes on different pages.
    const rawLines = source.split("\n"), subtopics = sourceSubtopics(rawLines);
    const anchors = sourceEvidence(source).anchors;
    const lines = anchors.map((anchor) => ({
      page: Math.max(start, Math.min(end, anchor.page ?? start)),
      subtopic: subtopics[anchor.lineIndex], text: anchor.text, marker: anchor.marker,
    }));
    const cited = new Set<number>();
    for (const group of evidence.trim().split(/\s*[;,]\s*/u)) {
      const match = /^E([1-9]\d*)(?:\s*[-–]\s*E([1-9]\d*))?$/.exec(group);
      if (!match) return { startPage: start, endPage: end };
      const from = Number(match[1]), to = Number(match[2] || match[1]);
      if (to < from || to > lines.length) return { startPage: start, endPage: end };
      for (let i = from; i <= to; i++) cited.add(i - 1);
    }
    const selected = [...cited].map((index) => lines[index]).filter((line) => !line.marker);
    if (selected.length) {
      const spans = citationSourceSpans(source, [...cited].map((index) => anchors[index]));
      const byPage = new Map<number, SourceCitationSpan[]>();
      for (const span of spans) {
        const page = Math.max(start, Math.min(end, span.page ?? start));
        byPage.set(page, [...(byPage.get(page) || []), span]);
      }
      const pages = [...byPage.keys()].sort((a, b) => a - b);
      return { startPage: pages[0], endPage: pages.at(-1)!, sourceExcerpt: sourcePreview(spans[0].text).excerpt,
        subtopic: selected.find((line) => line.subtopic)?.subtopic,
        sourceLocations: pages.map((page) => {
          const merged: SourceCitationSpan[] = [];
          for (const span of byPage.get(page)!.sort((a, b) => a.start - b.start)) {
            const previous = merged.at(-1);
            if (previous && span.start <= previous.end) {
              previous.end = Math.max(previous.end, span.end); previous.text = source.slice(previous.start, previous.end);
              previous.truncated ||= span.truncated;
            } else merged.push({ ...span });
          }
          const preview = sourcePreview(merged.map((span) => span.text).join("\n[…]\n"));
          return { startPage: page, endPage: page, excerpt: preview.excerpt,
            ...(preview.truncated || merged.some((span) => span.truncated) ? { truncated: true } : {}) };
        }) };
    }
  }
  const at = source.indexOf(excerpt);
  if (at < 0) return { startPage: start, endPage: end };
  const preceding = source.slice(0, at);
  const page = Number([...preceding.matchAll(/^Page (\d+)$/gm)].at(-1)?.[1]) || start;
  // Heading recognition needs both sides of the line, including its following
  // paragraph. Use the same complete-source context as evidence-based placement.
  const heading = sourceSubtopics(source.split(/\r?\n/u))[preceding.split(/\r?\n/u).length - 1];
  return { startPage: Math.max(start, Math.min(end, page)), endPage: Math.max(start, Math.min(end, page)),
    subtopic: heading?.trim().normalize("NFC"), sourceLocations: [{ startPage: page, endPage: page, excerpt }] };
}

export type QuestionGroup = { id: string; title: string; startPage: number; indices: number[] };
export function questionGroups(questions: QuizQuestion[], sections: DocumentSection[] = []): QuestionGroup[] {
  const groups = new Map<string, QuestionGroup>();
  questions.forEach((q, index) => {
    const section = sections.find((s) => ("sectionId" in q && q.sectionId ? s.id === q.sectionId :
      s.startPage <= q.startPage && s.endPage >= q.startPage));
    const id = section?.id || "unassigned";
    const group = groups.get(id) || { id, title: section?.title || "Câu hỏi chưa có bài xác định", startPage: section?.startPage || q.startPage, indices: [] };
    group.indices.push(index); groups.set(id, group);
  });
  return [...groups.values()];
}

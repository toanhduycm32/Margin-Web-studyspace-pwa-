import { indexDocumentSource } from "../shared/document-source";
import { clinicalSignalCount } from "../shared/education";
import { MAX_QUIZ_EDUCATIONAL_SIGNALS, quizBudgetSourceIdentity, type QuizBudgetInput } from "../shared/quiz-budget";
import type { DocumentSection, QuizStudyGuide } from "../shared/types";
import type { TextPage } from "./extract";
import { summaryBoundaryContext, type LearningSource } from "./learning-source";

const chapterTitle = /^(?:chapter|unit|part|chương|phần|bài)\s+(?:\d+|[ivx]+)(?:\s|[:.\-]|$)/iu;
const bookFrontMatter = /^(?:mục lục|lời nói đầu|lời tựa|giáo trình|sách giáo khoa|table of contents|preface|copyright)\b/imu;
const excerptTitle = /^(?:trích đoạn|trích chương|chương trích|excerpt|chapter extract)\s*[:.\-]/imu;
const relation = /(?:dẫn đến|do đó|có vai trò|có thể|giúp|tăng|giảm|gồm|phụ thuộc|chỉ khi|ngoại lệ|điều kiện|so với|phân biệt|chỉ định|ghi nhận|đặc trưng|cơ chế|tổn thương|nguyên nhân|tạo thành|thay đổi|located|causes?|results? in|increas|decreas|consists?|depends? on|provided|whereas|indicated|observed|characterized)/iu;
const technical = /(?:\d|tế bào|bệnh|răng|mô\s|nồng độ|cấu trúc|cấu tạo|tác dụng|tỷ lệ|đơn vị|quá trình|mẫu\s|cell|disease|structure|concentration|ratio|measurement)/iu;

function containsBook(original: readonly TextPage[], sections: readonly DocumentSection[], ranges: QuizBudgetInput["ranges"]) {
  const teaching = sections.filter((section) => section.role !== "front_matter");
  const chapters = new Set(teaching.filter(({ title }) => chapterTitle.test(title)).map(({ title }) => title.toLowerCase()));
  if (chapters.size >= 3) return true;
  const opening = original.slice(0, 8).map(({ text }) => text).join("\n");
  if (excerptTitle.test(opening)) return false;
  if (bookFrontMatter.test(opening)) return true;
  if (chapters.size) return false;
  // A PDF without a usable outline can still be book-length in academic scope.
  // Require distinct instructional signals rather than treating its page count as a proxy.
  return new Set(ranges.flatMap(({ educationalSignals }) => educationalSignals)).size >= 96;
}

// Used to deduplicate repeated source statements before allocating opportunities.
// The source identity itself is separately bound by SHA-256.
function signalFingerprint(text: string) {
  let first = 0x811c9dc5;
  let second = 0x9e3779b1;
  for (let index = 0; index < text.length; index++) {
    const unit = text.charCodeAt(index);
    first = Math.imul(first ^ unit, 0x01000193);
    second = Math.imul(second ^ unit, 0x85ebca6b);
  }
  return (first >>> 0).toString(16).padStart(8, "0") + (second >>> 0).toString(16).padStart(8, "0");
}

function rangeSignals(source: string) {
  const headings = new Set<string>();
  const relationships = new Set<string>();
  const facts = new Set<string>();
  const prose = new Set<string>();
  const sentenceSignal = (raw: string) => {
    const words = raw.normalize("NFC").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
    if (words.length < 7 || new Set(words).size < 6) return;
    const text = words.slice(0, 100).join(" ");
    if (relation.test(text)) relationships.add(`r:${signalFingerprint(text)}`);
    else if (technical.test(text)) facts.add(`t:${signalFingerprint(text)}`);
    else if (words.length >= 10) prose.add(`t:${signalFingerprint(text)}`);
  };
  for (const { blocks } of indexDocumentSource(source)) {
    for (const block of blocks) {
      if (block.kind === "heading" && !chapterTitle.test(block.text)) {
        const heading = block.text.replace(/^[\d.\s]+/u, "").normalize("NFC").toLowerCase().trim();
        if (heading.length > 5) headings.add(`h:${signalFingerprint(heading)}`);
      }
      if (block.kind !== "prose" && block.kind !== "list" && block.kind !== "table_text") continue;
      for (const sentence of block.text.split(/(?<=[.!?;])\s+|\n+/u)) sentenceSignal(sentence);
    }
  }
  // Sample across the range instead of simply using its first paragraphs.
  const values = [...headings, ...relationships, ...facts, ...[...prose].slice(0, 4)];
  const educationalSignals = values.length <= MAX_QUIZ_EDUCATIONAL_SIGNALS ? values :
    Array.from({ length: MAX_QUIZ_EDUCATIONAL_SIGNALS }, (_, index) =>
      values[Math.floor(index * (values.length - 1) / (MAX_QUIZ_EDUCATIONAL_SIGNALS - 1))]);
  return { educationalSignals, clinicalSignals: educationalSignals.length ? clinicalSignalCount(source) : 0 };
}

export async function createQuizBudgetInput(original: readonly TextPage[], chunks: readonly LearningSource[],
  sections: DocumentSection[], guides?: ReadonlyMap<string, QuizStudyGuide>): Promise<QuizBudgetInput> {
  const sectionIndices = new Map(sections.map(({ id }, index) => [id, index]));
  const encoder = new TextEncoder();
  const ranges: QuizBudgetInput["ranges"] = [];
  for (let start = 0; start < chunks.length; start += 16) {
    ranges.push(...await Promise.all(chunks.slice(start, start + 16).map(async (chunk, offset) => {
      const boundary = summaryBoundaryContext(chunks, start + offset, true);
      const guide = chunk.groupIndex === null ? undefined : guides?.get(chunk.section.id);
      const identity = quizBudgetSourceIdentity(chunk.text, boundary, guide);
      const checksum = await crypto.subtle.digest("SHA-256", encoder.encode(identity));
      const sourceHash = Array.from(new Uint8Array(checksum), (byte) => byte.toString(16).padStart(2, "0")).join("");
      return { startPage: chunk.startPage, endPage: chunk.endPage, sectionIndex: sectionIndices.get(chunk.section.id) ?? -1,
        sourceHash, emptyPages: chunk.emptyPages, excluded: chunk.excluded,
        ...(chunk.excluded ? { educationalSignals: [], clinicalSignals: 0 } : rangeSignals(chunk.text)) };
    })));
  }
  return { pageCount: original.length, book: containsBook(original, sections, ranges), sections, ranges };
}

// Keep evidence verbatim. This deterministic pass proposes reading targets, never a clinical verdict.
export type Witness = { page: number; chapter: string; text: string };
type ReaderPage = { page: number; text: string };
type Chapter = { title: string; startPage: number; endPage: number; role?: string };
export const knowledgeFormat = "chapter-layout-v2.1";
export const normalizeTerm = (value: string) => value.normalize("NFC").toLowerCase().replace(/\s+/gu, " ").trim();

// studyMaterials removes held-out regions. Recheck individual snippets as
// well, including when reading a signed projection from an earlier release.
export function teachingPassage(text: string, heading = false) {
  return !/[?？]|\[(?:Excluded from learning input|No extractable text)|(?:^|\s)(?:đáp án|đáp số|câu hỏi lượng giá|tự lượng giá|answer key|correct answer)(?!\p{L})/iu.test(text) &&
    !/^\s*(?:câu hỏi|câu\s*\d+[.):]|tài liệu tham khảo|references|bài tập|mục tiêu học tập|learning objectives|review questions|self[- ]assessment|exercises)/imu.test(text) &&
    (heading || !/^\s*[a-h][.)]\s/imu.test(text));
}

const axes = [
  ["drill-rate", /(?:tốc độ (?:quay|khoan)|tốc độ[^.!?\n]{0,100}khoan|khoan[^.!?\n]{0,100}tốc độ|vòng\s*\/\s*phút|drill(?:ing)? speed|rpm)/iu,
    /(?<!\p{L})(?:rung|nhiệt|vibration|heat)(?!\p{L})/iu],
  ["pulp-pattern", /(?:viêm tủy|viêm tuỷ|pulpitis)/iu, /(?:đau|kích thích|pain|stimulus)/iu],
  ["pulp-function", /(?:t(?:ủy|uỷ) răng|chức năng (?:của )?t(?:ủy|uỷ)|dental pulp)/iu, /(?:chức năng|function|t(?:ủy|uỷ) răng[^.!?]{0,80}(?:dinh dưỡng|bảo vệ))/iu],
  ["periodontal", /(?:nha chu|quanh răng|periodontitis)/iu, /(?:giai đoạn|tiến triển|phân độ|stage|grade)/iu],
  ["kinetics", /(?:thuốc|liều|drug|dose)/iu, /(?:thải trừ|bán thải|thanh thải|clearance|elimination|half.life)/iu],
] as const;

const relationPatterns = [
  ["exception", /(?:ngoại trừ|trừ khi|chỉ khi|ngoại lệ|không áp dụng|unless|except|only if)/iu],
  ["contrast", /(?:phân biệt|trái lại|trong khi|khác với|so với|whereas|unlike|compared)/iu],
  ["mechanism", /(?:bởi vì|dẫn đến|gây ra|do đó|làm (?:tăng|giảm)|vì |nhờ |phụ thuộc|causes?|depends on|because|results? in)/iu],
  ["quantity", /\d(?:[.,]\d+)?\s*(?:%|°|m[glm]|kg|g\/|mmol|rpm|vòng|giây|phút|kpa|hz|cm|mol|mmHg)/iu],
  ["structure", /(?:nằm (?:ở|trên|dưới|giữa)|tiếp giáp|cấu tạo|bao gồm|gồm |đi qua|tạo thành|located|comprises?|passes through)/iu],
  ["condition", /(?:nếu |khi |trong điều kiện|có thể|yếu tố|tăng|giảm|provided|may |increase|decrease)/iu],
  ["definition", /(?: là | được gọi|có vai trò|defined as|refers to|function of)/iu],
] as const;
export function academicRelation(text: string) {
  const axis = axes.find(([, subject, outcome]) => subject.test(text) && outcome.test(text))?.[0];
  const facets = relationPatterns.filter(([, pattern]) => pattern.test(text)).map(([kind]) => kind);
  const priority = (axis ? 3 : 0) + facets.reduce((n, facet) =>
    n + (["exception", "contrast", "mechanism"].includes(facet) ? 3 : 1), 0);
  return { axis, facets, priority };
}

// Keep consecutive lines under an explicit heading together. A child heading
// belongs to its parent, a peer does not. A table row stands on its own.
const sectionNumber = /^(\d+(?:\.\d+){1,4})\.?\s+\p{Lu}/u;
function evidenceBlocks(paragraph: string) {
  const lines = paragraph.split("\n").map(line => line.trim()).filter(Boolean);
  const blocks: string[] = [];
  for (let i = 0; i < lines.length;) {
    const first = lines[i++];
    if (first.includes(" │ ")) { blocks.push(first); continue; }
    const prefix = first.length <= 96 ? sectionNumber.exec(first)?.[1] : undefined;
    const lead = first.length <= 64 && first.endsWith(":");
    const block = [first];
    while (i < lines.length) {
      const next = lines[i];
      const number = sectionNumber.exec(next)?.[1];
      if (next.includes(" │ ") || (number && (!prefix || !number.startsWith(prefix + "."))) ||
          /^(?:chương|chapter|bài|unit)\s+\d/iu.test(next) ||
          (block.length > 1 && /^[-–•+]\s*[^:]{2,48}:/u.test(next)) ||
          (!prefix && !lead && /^(?:[-–•+]|\d+[.)]\s+|[A-D][.)]\s+)/u.test(next))) break;
      block.push(next);
      i++;
    }
    const span = block.join(" ").replace(/\s+/gu, " ");
    if (span.length <= (prefix || lead ? 600 : 320)) { blocks.push(span); continue; }
    // In a long section retain a literal, complete opening rather than
    // assigning its title to an arbitrary sentence later in the body.
    if (prefix || lead) {
      const end = span.slice(0, 699).lastIndexOf(". ");
      const opening = span.slice(0, end + 1);
      if (end > first.length + 20 && academicRelation(opening).axis) blocks.push(opening);
    }
    const statements = span.split(/(?<=[.!?])\s+/u);
    for (let j = 0; j < statements.length; j++) {
      const next = statements[j + 1];
      const extend = next && /^(?:trừ|tuy nhiên|ngoại lệ|điều này|vì vậy|however|except)/iu.test(next);
      blocks.push(extend ? statements[j] + " " + next : statements[j]);
    }
  }
  return blocks;
}

export function selectWitnesses(pages: readonly ReaderPage[], sections: readonly Chapter[]) {
  const entries: (Witness & { priority: number })[] = [];
  const skipped: number[] = [];
  let chapterIndex = 0;
  for (const { page, text } of pages) {
    while (sections[chapterIndex]?.endPage < page) chapterIndex++;
    const chapter = sections[chapterIndex];
    if (!chapter || page < chapter.startPage || chapter.role === "front_matter") continue;
    if (!text.trim()) { skipped.push(page); continue; }
    const paragraphs = text.normalize("NFC").split(/\n\s*\n/u);
    const candidates: typeof entries = [];
    for (const evidence of new Set(paragraphs.flatMap(evidenceBlocks))) {
      if (evidence.length < 20 || evidence.length > 700 || !teachingPassage(evidence)) continue;
      const { axis, facets, priority } = academicRelation(evidence);
      if (!priority) continue;
      // A later qualification can change an earlier lesson. Keep it in the
      // same projection budget even on a dense page of high-scoring examples.
      candidates.push({ page, chapter: chapter.title.slice(0, 240), text: evidence,
        priority: priority + (axis ? 3 : 0) + (facets.includes("exception") ? 10 : 0) });
    }
    const pageLeaders: typeof entries = [];
    for (const row of candidates.sort((a, b) => b.priority - a.priority)) {
      if (pageLeaders.some(w => w.text.includes(row.text) || row.text.includes(w.text))) continue;
      pageLeaders.push(row);
      if (pageLeaders.length === 3) break;
    }
    entries.push(...pageLeaders);
  }
  // Protect chapter breadth first, then spread across distinct pages before
  // spending any remaining capacity on additional witnesses on the same page.
  const sorted = entries.sort((a, b) => b.priority - a.priority);
  const first = new Set<string>();
  const leaders = sorted.filter(({ chapter }) => !first.has(chapter) && first.add(chapter));
  const represented = new Set(leaders.map(w => w.page));
  const breadth = sorted.filter(({ page }) => !represented.has(page) && represented.add(page));
  const selected = [...new Set([...leaders, ...breadth, ...sorted])].slice(0, 800).sort((a, b) => a.page - b.page);
  return { witnesses: selected.map(({ page, chapter, text }) => ({ page, chapter, text })), skipped,
    pageCount: pages.length, sampled: selected.length, candidates: entries.length };
}

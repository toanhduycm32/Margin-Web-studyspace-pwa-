import type { PDFDocumentProxy } from "pdfjs-dist";
import type { DocumentSection, QuizStudyGuide } from "@/lib/shared/types";
import type { TextPage } from "./extract";

type Marker = { page: number; title: string; source: "outline" | "heading" };
type OutlineItem = { title: string; dest?: string | unknown[] | null; items?: OutlineItem[] };

function cleanTitle(value: string): string {
  return value.normalize("NFC").replace(/\s+/g, " ").trim().slice(0, 110);
}

function fromMarkers(markers: Marker[], pages: TextPage[]): DocumentSection[] {
  const pageCount = pages.length;
  const ordered = markers.filter((item) => item.page >= 1 && item.page <= pageCount && item.title)
    .sort((a, b) => a.page - b.page);
  const selected: Marker[] = [];
  for (const marker of ordered) {
    if (selected.length && marker.page === selected.at(-1)!.page) continue;
    selected.push(marker);
    if (selected.length > 80) throw new Error("This PDF has more than 80 major sections. No partial resource was created.");
  }
  if (!selected.length) return [];
  if (selected[0].page > 1) {
    const prefix = pages.slice(0, selected[0].page - 1);
    // An excerpt can begin in the middle of a real lesson. Only treat the
    // inferred prefix as non-teaching matter when its opening identifies it.
    const opening = prefix.slice(0, 3).map((page) => page.text).join("\n");
    const frontMatter = prefix.length <= 12 &&
      (/(?:^|\n)\s*(?:MỤC LỤC|TABLE OF CONTENTS|CONTENTS|LỜI NÓI ĐẦU|PREFACE|FOREWORD)\s*(?:\n|$)/iu.test(opening) ||
        prefix.some((page) => /(?:^|\n)\s*(?:MỤC LỤC|TABLE OF CONTENTS|CONTENTS)\s*(?:\n|$)/iu.test(page.text)));
    selected.unshift({ page: 1, title: frontMatter ? "Phần đầu tài liệu (phân chia suy luận)" :
      "Nội dung trước đề mục đầu (phân chia suy luận)", source: "heading" });
  }
  return selected.map((marker, index) => ({ id: `section-${index + 1}`, title: marker.title,
    startPage: marker.page, endPage: (selected[index + 1]?.page || pageCount + 1) - 1,
    source: marker.title.includes("(phân chia suy luận)") ? "inferred" : marker.source,
    role: marker.title.startsWith("Phần đầu tài liệu") ? "front_matter" : "instruction" }));
}

function headingMarkers(pages: TextPage[], openingChaptersOnly = false): Marker[] {
  const markers: Marker[] = [];
  const major: Marker[] = [];
  const seen = new Set<string>();
  for (const page of pages) {
    const lines = page.text.split("\n").slice(0, 16).map(cleanTitle).filter(Boolean);
    // TOC entries are not actual chapter starts. Some PDFs split the chapter
    // number and title across two lines, including the Vietnamese reference book.
    if (lines.filter((line) => /\.{3}|…{2}/.test(line)).length >= 2 || lines.some((line) => /^MỤC LỤC$/iu.test(line))) continue;
    const majorIndex = lines.findIndex((line) => /^(?:chapter|unit|part|chương|phần|bài)\s+(?:\d+|[IVX]+)(?:\s|[:.\-]|$)/iu.test(line) && !/\.{3}|…{2}/.test(line));
    // Recovery only accepts a chapter at the opening of a page. A chapter
    // mentioned inside a bibliography can match the general heading detector.
    const opening = !openingChaptersOnly || (majorIndex < 3 && lines.slice(0, majorIndex).every((line) => line.length <= 48) &&
      !lines.some((line) => /^(?:MỤC LỤC|TABLE OF CONTENTS|CONTENTS)\s*[:.]?$/iu.test(line)));
    if (majorIndex >= 0 && opening) {
      let title = lines[majorIndex];
      if (/^(?:chapter|unit|part|chương|phần|bài)\s+(?:\d+|[IVX]+)\s*[:.\-]?$/iu.test(title) && lines[majorIndex + 1]) title += `: ${lines[majorIndex + 1]}`;
      if (!major.some((item) => item.title === title)) major.push({ page: page.page, title: cleanTitle(title), source: "heading" });
    }
    if (openingChaptersOnly) continue;
    const heading = lines.find((line) => line.length >= 5 && line.length <= 95 && (
      /^(?:chapter|unit|part|section|chương|phần|bài)\s+(?:\d+|[IVX]+)/i.test(line) ||
      /^\d{1,2}(?:\.\d{1,2})?\s+[A-ZÀ-Ỹ][^.!?]{4,85}$/.test(line)
    ));
    if (!heading || seen.has(heading.toLocaleLowerCase())) continue;
    seen.add(heading.toLocaleLowerCase());
    markers.push({ page: page.page, title: heading, source: "heading" });
  }
  return major.length || openingChaptersOnly ? major : markers;
}

export function detectHeadingSections(pages: TextPage[]): DocumentSection[] {
  return fromMarkers(headingMarkers(pages), pages);
}

export function boundedReadablePages(pages: TextPage[], legacy = false): TextPage[] {
  const minimumRepeat = Math.max(12, Math.ceil(pages.length * 0.8));
  if (pages.length < minimumRepeat) return pages;
  const shortText = pages.map(({ text, marginOnly }) => {
    const normalized = text.trim().normalize("NFC");
    // Frequency cannot distinguish a repeated lesson from a scan footer.
    // For text-only imports accept explicit copy stamps, never arbitrary prose.
    if (!legacy && !marginOnly && !/^(?:mã bản sao|bản sao lưu hành|copy id|watermark)\s/iu.test(normalized)) return "";
    return normalized.length <= 64 && !/[\r\n]/u.test(normalized) ? normalized.replace(/\s+/gu, " ") : "";
  });
  const counts = new Map<string, number>();
  for (const text of shortText) if (text) counts.set(text, (counts.get(text) || 0) + 1);
  // A dominant short line on its own can be a scan footer or title marker.
  // Retain source text elsewhere, including pages with a distinct body.
  const repeated = [...counts].find(([, count]) => count >= minimumRepeat)?.[0];
  return repeated ? pages.map((page, index) => shortText[index] === repeated ? { ...page, text: "" } : page) : pages;
}

export function sectionLearningText(pages: TextPage[], sections: DocumentSection[]): TextPage[] {
  return sections.flatMap((section) => {
    let excluded = section.role === "front_matter";
    return pages.filter((page) => page.page >= section.startPage && page.page <= section.endPage).map((page) => {
      const lines = page.text.normalize("NFC").split("\n");
      const kept: string[] = [];
      for (const line of lines) {
        if (/^\s*(?:TỰ LƯỢNG GIÁ|TỰ ĐÁNH GIÁ|CÂU HỎI (?:ÔN TẬP|TỰ LƯỢNG GIÁ)|TÀI LIỆU THAM KHẢO|REFERENCES|SELF.ASSESSMENT)\s*[:.]?\s*$/iu.test(line)) excluded = true;
        if (!excluded) kept.push(line);
      }
      return { page: page.page, text: kept.join("\n") };
    });
  });
}

const objectiveHeading = /^(?:MỤC TIÊU(?: HỌC TẬP| BÀI HỌC)?|(?:LEARNING )?OBJECTIVES)\s*[:.]?$/iu;
const objectiveLead = /^(?:sau khi học|học xong|kết thúc bài|after (?:studying|completing)|by the end|students? (?:can|will)|you (?:can|will))\b/iu;
const objectiveItem = /^(?:(\d{1,2})[.)]|[-•–])\s+((?:trình bày|mô tả|giải thích|phân biệt|so sánh|liệt kê|nêu|nhận biết|nhận diện|xác định|phân tích|định nghĩa|vận dụng|áp dụng|hiểu|biết|describe|explain|distinguish|compare|list|identify|analy[sz]e|define|apply)(?=\s|$).*)$/iu;
const exerciseHeading = /^(?:TỰ LƯỢNG GIÁ|TỰ ĐÁNH GIÁ|CÂU HỎI (?:ÔN TẬP|TỰ LƯỢNG GIÁ)|SELF[- ]ASSESSMENT|REVIEW QUESTIONS|EXERCISES)\s*[:.]?$/iu;
const referenceHeading = /^(?:TÀI LIỆU THAM KHẢO|REFERENCES|BIBLIOGRAPHY)\s*[:.]?$/iu;
const answerHeading = /^(?:ĐÁP ÁN|ĐÁP SỐ|ANSWER KEY|CORRECT ANSWERS?)\s*(?:[.:]?\s*$|[:：]\s*\S)/iu;
const instructionHeading = /^(?:NỘI DUNG (?:BÀI HỌC|HỌC TẬP)|LESSON CONTENT|INSTRUCTIONAL CONTENT)\s*[:.]?$/iu;
const exerciseStem = /^(?:(?:Câu|Question)\s+)?\d{1,3}[.):-]\s*(.*)$/iu;
const choiceLine = /^[A-H][.)]\s+/u;

// Only recognize an explicit opening list. Ambiguous headings and ordinary
// paragraphs stay in the evidence instead of being assigned a different role.
function openingObjectives(lines: string[]) {
  const start = lines.slice(0, 24).findIndex((line) => objectiveHeading.test(line.trim()));
  if (start < 0) return { lines, objectives: [] };
  let end = start + 1;
  while (end < lines.length && end - start <= 5 &&
    (!lines[end].trim() || objectiveLead.test(lines[end].trim()))) end++;
  const objectives: string[] = [];
  let lastNumber = 0;
  while (end < lines.length) {
    const match = objectiveItem.exec(lines[end].trim());
    if (!match || (match[1] && Number(match[1]) !== lastNumber + 1)) break;
    if (match[1]) lastNumber++;
    let objective = match[2];
    end++;
    while (end < lines.length && /^\p{Ll}/u.test(lines[end].trim()) && !/[.!?;:]\s*$/u.test(objective) &&
      objective.length + lines[end].length < 400) {
      objective += " " + lines[end].trim();
      end++;
    }
    if (objectives.length < 8) objectives.push(objective.slice(0, 400));
    const next = lines[end]?.trim() === "" ? objectiveItem.exec(lines[end + 1]?.trim() || "") : null;
    if (next && (!next[1] || Number(next[1]) === lastNumber + 1)) end++;
  }
  // A removed objective list leaves a source boundary. Do not let the
  // source catalog join the preceding byline and the first teaching text.
  return objectives.length ? { lines: [...lines.slice(0, start), "", ...lines.slice(end)], objectives } : { lines, objectives };
}

export function studyMaterials(pages: TextPage[], sections: DocumentSection[],
  kind: "summary" | "quiz", allowInstructionalResumption = true) {
  const guides = new Map<string, QuizStudyGuide>();
  const instructional = sections.flatMap((section) => {
    const objectives: string[] = [];
    const patterns = new Set<QuizStudyGuide["patterns"][number]>();
    let role: "instruction" | "exercise" | "answer_key" | "excluded" =
      section.role === "front_matter" ? "excluded" : "instruction";
    let stem = "";
    const assessStem = () => {
      if (/bệnh nhân|người bệnh|tình huống|ca lâm sàng|\bpatient\b|\bcase\b/iu.test(stem)) patterns.add("interpret_case");
      if (/triệu chứng|dấu hiệu|chẩn đoán|phân biệt|findings?|diagnos|distinguish/iu.test(stem)) patterns.add("distinguish_findings");
      if (/cơ chế|(?:yếu tố|nguyên nhân).*(?:nào|trừ)|so sánh|mechanisms?|compare/iu.test(stem)) patterns.add("compare_mechanisms");
      stem = "";
    };
    const selected = pages.slice(section.startPage - 1, section.endPage).map((page) => {
      let lines = page.text.normalize("NFC").split(/\r?\n/u);
      if (kind === "quiz" && page.page === section.startPage && role === "instruction") {
        const opening = openingObjectives(lines);
        lines = opening.lines;
        objectives.push(...opening.objectives);
      }
      const kept: string[] = [];
      for (const raw of lines) {
        const line = raw.trim();
        if (role === "excluded") break;
        if (referenceHeading.test(line)) {
          assessStem();
          role = "excluded";
        } else if (answerHeading.test(line)) {
          assessStem();
          role = allowInstructionalResumption ? "answer_key" : "excluded";
        } else if (allowInstructionalResumption && (role === "exercise" || role === "answer_key") && instructionHeading.test(line)) {
          // Require an explicit teaching boundary. A numbered stem or choice
          // can look like a section title and must stay outside factual input.
          assessStem();
          role = "instruction";
          if (kept.at(-1)?.trim()) kept.push("");
        } else if (exerciseHeading.test(line)) {
          assessStem();
          role = "exercise";
        } else if (role === "instruction") {
          kept.push(raw);
        } else if (kind === "quiz" && role === "exercise") {
          const next = exerciseStem.exec(line);
          if (next || choiceLine.test(line)) assessStem();
          if (next) stem = next[1].slice(0, 400);
          else if (stem && line && !choiceLine.test(line)) stem = (stem + " " + line).slice(0, 400);
        }
      }
      return { page: page.page, text: kept.join("\n") };
    });
    assessStem();
    if (objectives.length || patterns.size) guides.set(section.id, { objectives, patterns: [...patterns] });
    return selected;
  });
  return { pages: instructional, guides };
}

export function quizStudyMaterials(pages: TextPage[], sections: DocumentSection[], allowInstructionalResumption = false) {
  return studyMaterials(pages, sections, "quiz", allowInstructionalResumption);
}

async function outlineMarkers(pdf: PDFDocumentProxy): Promise<Marker[]> {
  const outline = await pdf.getOutline() as OutlineItem[] | null;
  if (!outline?.length) return [];
  const major = outline.length === 1 && outline[0].items?.length ? outline[0].items! : outline;
  const markers: Marker[] = [];
  for (const item of major) {
    const title = cleanTitle(item.title || "");
    if (!title || !item.dest) continue;
    try {
      const destination = typeof item.dest === "string" ? await pdf.getDestination(item.dest) : item.dest;
      if (!Array.isArray(destination) || destination[0] == null) continue;
      const index = typeof destination[0] === "number" ? destination[0]
        : await pdf.getPageIndex(destination[0] as Parameters<PDFDocumentProxy["getPageIndex"]>[0]);
      if (!Number.isInteger(index) || index < 0) continue;
      markers.push({ page: index + 1, title, source: "outline" });
    } catch { /* A broken PDF bookmark must not block text extraction. */ }
  }
  return markers;
}

function missingChapterMarkers(pages: TextPage[], sections: DocumentSection[]): Marker[] {
  const byPage = new Map(headingMarkers(pages, true).map((marker) => [marker.page, marker]));
  const recovered: Marker[] = [];
  for (const section of sections) {
    if (section.role === "front_matter") continue;
    let referencesStarted = false;
    for (let page = section.startPage; page <= section.endPage; page++) {
      const marker = byPage.get(page);
      if (referencesStarted && marker) {
        recovered.push(marker);
        referencesStarted = false;
      }
      if (pages[page - 1].text.split(/\r?\n/u).some((line) => referenceHeading.test(line.trim().normalize("NFC"))))
        referencesStarted = true;
    }
  }
  return recovered;
}

export async function documentSections(pdf: PDFDocumentProxy, pages: TextPage[], recoverOutline = false): Promise<DocumentSection[]> {
  let markers: Marker[] = [];
  try { markers = await outlineMarkers(pdf); } catch { /* Fall back to text headings. */ }
  const fromOutline = markers.length ? fromMarkers(markers, pages) : [];
  if (fromOutline.length) {
    const recovered = recoverOutline ? missingChapterMarkers(pages, fromOutline) : [];
    return recovered.length ? fromMarkers([...markers, ...recovered], pages) : fromOutline;
  }
  const fromText = detectHeadingSections(pages);
  if (fromText.length) return fromText;
  // No source heading evidence: expose the uncertainty instead of inventing chapters.
  const width = Math.max(1, Math.ceil(pages.length / Math.min(8, Math.ceil(pages.length / 12))));
  const result: DocumentSection[] = [];
  for (let start = 1; start <= pages.length; start += width) {
    const end = Math.min(pages.length, start + width - 1);
    result.push({ id: `section-${result.length + 1}`, title: `Trang ${start}–${end} (phân chia suy luận)`,
      startPage: start, endPage: end, source: "inferred" });
  }
  return result;
}

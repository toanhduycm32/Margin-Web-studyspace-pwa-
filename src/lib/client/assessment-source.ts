import type { DocumentSection } from "../shared/types";
import { readablePageText } from "../shared/source-context";
import { indexDocumentSource } from "../shared/document-source";
import { MAX_CHUNKS, MAX_CHUNK_CHARACTERS, type TextPage } from "./extract";

type AssessmentSource = {
  section: DocumentSection;
  startPage: number;
  endPage: number;
  text: string;
  emptyPages: number[];
  excluded: boolean;
  groupIndex: number | null;
};
const SOURCE_BUDGET = 14_000;

// This layer groups original pages directly by lesson and source capacity.
// No assessment count, type or inference task is chosen here.
export function assessmentSource(original: TextPage[], learning: TextPage[], sections: DocumentSection[]) {
  const coverage: AssessmentSource[] = [], groups: AssessmentSource[] = [];
  let nextPage = 1;
  for (const section of sections) {
    if (section.startPage !== nextPage || section.endPage > original.length || section.endPage < nextPage)
      throw new Error("Cấu trúc bài học không bao phủ liên tục các trang PDF.");
    let current: AssessmentSource | undefined;
    let readable = 0;
    const flush = () => {
      if (!current) return;
      if (readable >= 40 && section.role !== "front_matter") {
        current.groupIndex = groups.length;
        groups.push(current);
      }
      coverage.push(current);
      current = undefined;
      readable = 0;
    };
    for (; nextPage <= section.endPage; nextPage++) {
      const row = original[nextPage - 1], selected = learning[nextPage - 1];
      if (row?.page !== nextPage || selected?.page !== nextPage)
        throw new Error("Các trang PDF trích xuất không khớp thứ tự.");
      const text = readablePageText(selected.text);
      const unreadable = !row.text.trim();
      const rendered = `Page ${nextPage}\n${text || (unreadable ? "[No extractable text]" : "[Excluded from learning input]")}`;
      if (rendered.length > MAX_CHUNK_CHARACTERS) throw new Error(`Trang ${nextPage} chứa quá nhiều chữ để xử lý an toàn.`);
      const beginsHeading = current && current.text.length >= 10_000 &&
        indexDocumentSource(rendered)[0]?.blocks.slice(0, 2).some((block) => block.kind === "heading");
      if (current && (current.text.length + rendered.length + 2 > SOURCE_BUDGET || beginsHeading)) flush();
      current ||= { section, startPage: nextPage, endPage: nextPage, text: "", emptyPages: [], excluded: true, groupIndex: null };
      current.endPage = nextPage;
      current.text += `${current.text ? "\n\n" : ""}${rendered}`;
      if (unreadable) current.emptyPages.push(nextPage);
      if (text) { current.excluded = false; readable += text.length; }
    }
    flush();
  }
  if (nextPage !== original.length + 1 || !coverage.length || coverage.length > MAX_CHUNKS)
    throw new Error("Tài liệu vượt phạm vi xử lý theo bài hiện tại.");
  return { coverage, groups };
}

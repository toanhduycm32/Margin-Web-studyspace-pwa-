import type { DocumentSection } from "../shared/types";
import { MAX_SOURCE_WINDOW_CHARACTERS, readablePageText, type BoundaryContext } from "../shared/source-context";
import { selectWitnesses } from "../shared/academic-relations";
import { indexDocumentSource } from "../shared/document-source";
import { extractPageText, extractTextPages, orderTwoColumnText, withoutMarginPageNumbers, MAX_CHUNKS, MAX_CHUNK_CHARACTERS, type TextPage } from "./extract";
import { ADAPTIVE_QUIZ_PROFILE, BOUNDED_QUIZ_PROFILE, isNemotronLearningPlan, NEMOTRON_COMPACT_PLAN, NEMOTRON_PROFESSIONAL_PLAN, NEMOTRON_QUIZ_COVERAGE_PLAN, NEMOTRON_QUIZ_QUALITY_PLAN, NEMOTRON_QUIZ_REPAIR_PLAN } from "../shared/limits";
import { sourceLearningDemands } from "../shared/education";
import type { GenerationOperation } from "../shared/types";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { boundedReadablePages, documentSections, sectionLearningText, studyMaterials } from "./structure";
import { packAssessmentWindows } from "./assessment-batches";

export type LearningSource = {
  section: DocumentSection;
  startPage: number;
  endPage: number;
  text: string;
  emptyPages: number[];
  excluded: boolean;
  groupIndex: number | null;
  parts?: number[];
};
const SOURCE_BUDGET = 14_000;
const CONTINUATION_BUDGET = 18_000;
const COMPLEX_SOURCE_BUDGET = 12_000;
const COMPLEX_CONTINUATION_BUDGET = 14_000;

type PdfPage=Awaited<ReturnType<PDFDocumentProxy["getPage"]>>;
type PdfItems=Awaited<ReturnType<PdfPage["getTextContent"]>>["items"];
type Span={start:number;end:number;x:number;y:number;width:number;height:number};
type PageEvidence={
  page:number; text:string; spans:readonly Readonly<Span>[];
  fallback?:string; missing?:string;
};
const coordinates=new WeakMap<TextPage,PageEvidence>();

// Match exact runs in normalized reading order. Offsets use JS string indices
// (UTF-16). Synthetic separators and repaired glyphs never acquire guessed boxes.
function locateRuns(text:string,items:PdfItems,view:number[]) {
  const spans:Span[]=[];
  let cursor=0, incomplete=false;
  const ordered=orderTwoColumnText(withoutMarginPageNumbers(items,view),view);
  for(const item of ordered) {
    if(!("str" in item))continue;
    const token=item.str.normalize("NFC").replace(/[\t ]+/gu," ").trim();
    if(!token || token==="│")continue;
    const start=text.indexOf(token,cursor);
    const [x,y]=item.transform?.slice(4,6)??[];
    if(start<0 || ![x,y,item.width,item.height].every(Number.isFinite)){incomplete=true;continue;}
    if(text.slice(cursor,start).replace(/[\s│]/gu,""))incomplete=true;
    cursor=start+token.length;
    spans.push(Object.freeze({start,end:cursor,x,y,width:item.width,height:item.height}));
  }
  if(text.slice(cursor).trim())incomplete=true;
  return {spans:Object.freeze(spans),incomplete};
}

async function missingText(page:PdfPage) {
  try {
    const {OPS}=await import("pdfjs-dist/legacy/build/pdf.min.mjs");
    const {fnArray}=await page.getOperatorList();
    if(!fnArray.length)return "trang trắng";
    if(fnArray.some(code=>code===OPS.paintImageXObject || code===OPS.paintInlineImageXObject ||
        code===OPS.paintImageMaskXObject))return "ảnh hoặc bản quét chưa có chữ đọc được";
  } catch { return "không xác định được lớp chữ"; }
  return "không trích xuất được chữ";
}

// Observe the exact content returned to the existing extractor once, keeping
// geometry out of signed layout-v2 text, legacy inventories, and browser storage.
export async function extractStudyPages(pdf:PDFDocumentProxy,onProgress:(page:number,total:number)=>void,signal?:AbortSignal) {
  const evidence:PageEvidence[]=[];
  const source={
    numPages:pdf.numPages,
    async getPage(number:number) {
      const page=await pdf.getPage(number);
      return {view:page.view,async getTextContent() {
        const content=await page.getTextContent();
        const items=withoutMarginPageNumbers(content.items,page.view);
        const text=extractPageText(items,page.view);
        const {spans,incomplete}=locateRuns(text,content.items,page.view);
        const missing=text.trim() ? undefined : await missingText(page);
        evidence.push(Object.freeze({page:number,text,spans,missing,
          fallback:incomplete?"thiếu một phần tọa độ, dùng mốc chữ":undefined}));
        return content;
      }};
    }
  };
  const pages=await extractTextPages(source as unknown as PDFDocumentProxy,onProgress,signal);
  signal?.throwIfAborted();
  pages.forEach((row,i)=>{
    const record=evidence[i];
    if(row.page!==record?.page || row.text!==record.text)throw Error("Thứ tự hoặc lớp chữ của trang PDF đã đổi.");
    coordinates.set(row,record);
  });
  return pages;
}

export function sourceWarnings(pages:TextPage[]) {
  const reasons=new Map<string,number[]>();
  for(const row of pages) {
    const info=coordinates.get(row);
    const reason=info?.missing || info?.fallback || (row.marginOnly?"chỉ thấy chữ ở lề":undefined);
    if(!reason)continue;
    const indices=reasons.get(reason)??[];
    indices.push(row.page);reasons.set(reason,indices);
  }
  return [...reasons].map(([reason,ids])=>"Trang "+ids.slice(0,12).join(", ")+
    (ids.length>12?" và "+(ids.length-12)+" trang khác":"")+" · "+reason+".");
}

function sourceProvenance(original:TextPage[],teaching:TextPage[],sections:DocumentSection[],groups:LearningSource[]) {
  let previousHeader:{page:number;start:number;end:number;section:string;columns:number}|undefined;
  return Object.freeze(original.map((row,i)=>{
    const info=coordinates.get(row);
    if(info && (info.page!==row.page || info.text!==row.text))throw Error("Nội dung đã đổi sau khi xác định tọa độ chữ.");
    const section=sections.find(s=>s.startPage<=row.page && row.page<=s.endPage);
    if(!section)throw Error("Không xác định được mục của trang PDF.");
    const group=groups.find(g=>g.startPage<=row.page && row.page<=g.endPage);
    const blocks=indexDocumentSource("Page "+row.page+"\n"+row.text)[0]?.blocks??[];
    const lines=[...row.text.matchAll(/^[^\n]*/gmu)];
    const anchors=lines.map((m,index)=>{
      const start=m.index!,end=start+m[0].length;
      const cells=m[0].split(" │ ");
      const block=blocks.find(b=>b.firstLine<=index+1 && b.lastLine>=index+1);
      const spans=info?.spans.filter(s=>s.start>=start && s.end<=end)??[];
      if(cells.length>1) {
        // A single aligned row cannot reverse physical columns. Refuse it
        // before budgeting rather than attaching a unit to the wrong value.
        let offset=start;
        const positions=cells.map(cell=>{
          const x=spans.find(s=>s.start>=offset && s.end<=offset+cell.length)?.x;
          offset+=cell.length+3;
          return x;
        });
        if(positions.some((x,k)=>k>0 && x!==undefined && positions[k-1]!==undefined && x<=positions[k-1]!))
          throw Error("Thứ tự cột trong bảng chưa rõ ở trang "+row.page+". Hãy kiểm tra bản PDF.");
        if(!previousHeader || previousHeader.section!==section.id || previousHeader.page<row.page-1 ||
            previousHeader.columns!==cells.length || !cells.some(cell=>/\d/u.test(cell)))
          previousHeader=Object.freeze({page:row.page,start,end,section:section.id,columns:cells.length});
      } else if(m[0].trim())previousHeader=undefined;
      return Object.freeze({start,end,kind:block?.kind,section:section.id,group:group?.groupIndex,
        header:previousHeader,spans:Object.freeze(spans),
        references:Object.freeze([...m[0].matchAll(/(?:trang|page|xem bảng|bảng|hình)\s+(\d+)/giu)].map(match=>match[0]))});
    });
    return Object.freeze({page:row.page,section:section.id,role:teaching[i]?.text.trim()?section.role??"instruction":"excluded",
      objectives:Object.freeze([...(section.objectives??[])]),anchors:Object.freeze(anchors),missing:info?.missing,
      fallback:info?info.fallback:"chỉ có văn bản"});
  }));
}

// Both preflight and resume must derive the same windows and hashes. A stored
// operation without a format marker predates table and role recovery.
export async function prepareStudySource(pdf: PDFDocumentProxy, extracted: TextPage[], options:
  Pick<GenerationOperation, "kind" | "executionPlan" | "quizProfile" | "quizBudget" | "sourceFormat">) {
  const { kind, executionPlan, quizProfile, quizBudget } = options;
  const current = options.sourceFormat === "layout-v2";
  const coverage = kind === "quiz" && executionPlan === NEMOTRON_QUIZ_COVERAGE_PLAN;
  const bounded = coverage && quizProfile === BOUNDED_QUIZ_PROFILE;
  const raw = current ? extracted : extracted.map(({ page, text, legacyText }) => ({ page, text: legacyText ?? text }));
  const pages = current || quizBudget ? boundedReadablePages(raw, !current) : raw;
  const sections = quizBudget?.sections ?? await documentSections(pdf, pages, current);
  const materials = current || coverage
    ? studyMaterials(pages, sections, kind, current || bounded || quizProfile === ADAPTIVE_QUIZ_PROFILE)
    : undefined;
  const teaching = materials?.pages ?? sectionLearningText(pages, sections);
  // Keep layout pages before transport coalescing. Role projection is replayed
  // over this exact inventory at the server before any model sees a passage.
  const inventoryPages = pages.map(({ page, text }) => ({ page, text }));
  const plan = learningSource(pages, teaching, sections, executionPlan, kind, quizProfile);
  const semanticPlan = current && bounded ? packAssessmentWindows(plan) : plan;
  const provenance=current ? sourceProvenance(extracted,teaching,sections,semanticPlan.groups) : undefined;
  return { pages, sections, materials, semanticPlan, inventoryPages, provenance };
}

// Knowledge identity must not depend on which action first opened the book.
// Both actions exclude held-out tests and planning-only goals for this projection.
// Summary and Quiz still use their own instructional pages for generation.
export function academicWitnesses(study: Awaited<ReturnType<typeof prepareStudySource>>) {
  return selectWitnesses(studyMaterials(study.pages, study.sections, "quiz", true).pages, study.sections);
}

// This layer groups original pages directly by lesson and source capacity.
// Both actions preserve lesson order. Dense professional work can use
// smaller windows so the writer can finish within its reasoning budget.
export function learningSource(original: TextPage[], learning: TextPage[], sections: DocumentSection[],
  executionPlan?: GenerationOperation["executionPlan"], kind?: GenerationOperation["kind"],
  quizProfile?: GenerationOperation["quizProfile"]) {
  const combined = isNemotronLearningPlan(executionPlan);
  const repairQuiz = kind === "quiz" && executionPlan === NEMOTRON_QUIZ_REPAIR_PLAN;
  const coveragePlan = executionPlan === NEMOTRON_QUIZ_COVERAGE_PLAN;
  const coverageQuiz = kind === "quiz" && coveragePlan;
  const adaptiveQuiz = coverageQuiz && quizProfile === ADAPTIVE_QUIZ_PROFILE;
  const boundedQuiz = coverageQuiz && quizProfile === BOUNDED_QUIZ_PROFILE;
  const splitComplex = kind !== undefined && (executionPlan === NEMOTRON_COMPACT_PLAN ||
    executionPlan === NEMOTRON_QUIZ_QUALITY_PLAN ||
    (kind === "summary" && executionPlan === NEMOTRON_PROFESSIONAL_PLAN));
  const sourceBudget = boundedQuiz || repairQuiz ? 7_000 : coverageQuiz ? 3_200 : combined ? 22_000 : SOURCE_BUDGET;
  const continuationBudget = boundedQuiz || repairQuiz ? 8_500 : coverageQuiz ? 4_000 : combined ? 25_000 : CONTINUATION_BUDGET;
  const headingBoundary = combined ? 16_000 : 10_000;
  const coverage: LearningSource[] = [], groups: LearningSource[] = [];
  let nextPage = 1;
  for (const section of sections) {
    if (section.startPage !== nextPage || section.endPage > original.length || section.endPage < nextPage)
      throw new Error("Cấu trúc bài học không bao phủ liên tục các trang PDF.");
    let current: LearningSource | undefined;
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
      const text = readablePageText(selected.text, coveragePlan);
      const unreadable = !row.text.trim();
      const rendered = `Page ${nextPage}\n${text || (unreadable ? "[No extractable text]" : "[Excluded from learning input]")}`;
      if (rendered.length > MAX_CHUNK_CHARACTERS) throw new Error(`Trang ${nextPage} chứa quá nhiều chữ để xử lý an toàn.`);
      const beginsHeading = current && current.text.length >= headingBoundary &&
        indexDocumentSource(rendered)[0]?.blocks.slice(0, 2).some((block) => block.kind === "heading");
      const beginsAssessmentTopic = current && (
        (boundedQuiz || repairQuiz) && current.text.length >= 3_000 &&
          /^(?:\d+\.\s*)?(?:phân loại|chẩn đoán|triệu chứng|điều trị|dự phòng|classification|diagnosis|management)(?:\s|[:.]|$)/iu.test(text) ||
        coverageQuiz && !boundedQuiz && current.text.length >= 1_100 &&
          /^(?:\d+\.\s*)?(?:nguyên nhân|sinh lý|cơ chế|phân loại|chẩn đoán|triệu chứng|điều trị|dự phòng|etiology|mechanisms?|classification|diagnosis|management|prevention)(?:\s|[:.]|$)/iu.test(text));
      if (current) {
        const size = current.text.length + rendered.length + 2;
        // Dense work can consume the full reasoning budget before its
        // first final token. Separate it at a page boundary and keep continuations.
        const complex = splitComplex && size > COMPLEX_SOURCE_BUDGET &&
          sourceLearningDemands(current.text + "\n\n" + rendered).reasoning;
        const routineQuiz = adaptiveQuiz && size > sourceBudget &&
          !sourceLearningDemands(current.text + "\n\n" + rendered).reasoning;
        const pageBudget = routineQuiz ? 5_600 : complex ? COMPLEX_SOURCE_BUDGET : sourceBudget;
        const pageContinuationBudget = routineQuiz ? 6_500 : complex ? COMPLEX_CONTINUATION_BUDGET : continuationBudget;
        const priorMarker = current.text.lastIndexOf(`Page ${current.endPage}\n`);
        const continuation = size > pageBudget && size <= pageContinuationBudget &&
          indexDocumentSource(`${current.text.slice(priorMarker)}\n\n${rendered}`)[1]?.blocks[0]?.continuesPrevious;
        const separateExcluded = coverageQuiz && !boundedQuiz && !unreadable && current.excluded === Boolean(text);
        if (separateExcluded || beginsHeading || (beginsAssessmentTopic && !continuation) || (size > pageBudget && !continuation)) flush();
      }
      current ||= { section, startPage: nextPage, endPage: nextPage, text: "", emptyPages: [], excluded: true, groupIndex: null };
      current.endPage = nextPage;
      current.text += `${current.text ? "\n\n" : ""}${rendered}`;
      if (unreadable) current.emptyPages.push(nextPage);
      if (text) { current.excluded = false; readable += text.length; }
    }
    flush();
  }
  if (!boundedQuiz && (splitComplex || repairQuiz || coverageQuiz) && coverage.length > MAX_CHUNKS)
    return learningSource(original, learning, sections, executionPlan);
  if (nextPage !== original.length + 1 || !coverage.length || coverage.length > (boundedQuiz ? 5_000 : MAX_CHUNKS))
    throw new Error("Tài liệu vượt phạm vi xử lý theo bài hiện tại.");
  return { coverage, groups };
}

export function summaryBoundaryContext(coverage: readonly LearningSource[], index: number, includeAdjacent = false): BoundaryContext | undefined {
  const current = coverage[index];
  if (!current || current.excluded) return;
  const first = (range: LearningSource) => range.text.split(/\n\n(?=Page \d+\n)/u, 1)[0];
  const last = (range: LearningSource) => range.text.slice(range.text.lastIndexOf(`Page ${range.endPage}\n`));
  const bridges = (left: string, right: string) => indexDocumentSource(`${left}\n\n${right}`)[1]?.blocks[0]?.continuesPrevious;
  const readable = (page: string) => !/^Page \d+\n\[(?:No extractable text|Excluded from learning input)/u.test(page);
  const context: BoundaryContext = {};
  let remaining = Math.min(MAX_SOURCE_WINDOW_CHARACTERS - current.text.length, includeAdjacent ? 4_800 : Infinity);
  const before = coverage[index - 1];
  if (before?.section.id === current.section.id) {
    const page = last(before);
    if (page.length + 2 <= remaining && (includeAdjacent ? readable(page) : bridges(page, first(current)))) {
      context.before = { page: before.endPage, text: page.slice(page.indexOf("\n") + 1) };
      remaining -= page.length + 2;
    }
  }
  const after = coverage[index + 1];
  if (after?.section.id === current.section.id) {
    const page = first(after);
    if (page.length + 2 <= remaining && (includeAdjacent ? readable(page) : bridges(last(current), page)))
      context.after = { page: after.startPage, text: page.slice(page.indexOf("\n") + 1) };
  }
  return context.before || context.after ? context : undefined;
}

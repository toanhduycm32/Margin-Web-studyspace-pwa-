import type { PDFDocumentProxy } from "pdfjs-dist";
import { createHash } from "node:crypto";
import { extractPageText, extractTextPages } from "../client/extract";
import { prepareStudySource } from "../client/learning-source";
import { sectionInventory } from "../client/section-quiz";
import { createQuizBudgetInput } from "../client/quiz-budget-source";
import { BOUNDED_QUIZ_PROFILE, NEMOTRON_QUIZ_COVERAGE_PLAN } from "../shared/limits";
import { allocateQuizBudget } from "../shared/quiz-budget";
import { indexSource } from "./section-quiz";
import { teachingPassage } from "../shared/academic-relations";
import type { mechanicalStudyDelivery, nemotronStudyProfile } from "./nemotron-study-profile";

export type Evidence = {
  id: string; page: number; from: number; to: number; text: string; headings: string[];
  table?: { heads: string[]; cells: string[]; caption?:TableRef; header?:TableRef; note?:TableRef }; uncertain?: true;
};
export type Section = { key: string; title: string; group: string; anchors: Evidence[];
  identity?:string; startPage?:number; endPage?:number; missing?:number[] };
export type StudySource = {
  pages: number; excluded: { start: number; end: number; reason: string }[];
  groups: { id: string; title: string }[]; sections: Section[];
  workflow?:"catalog-v4" | "catalog-v5";
  profile?: typeof nemotronStudyProfile;
  delivery?: typeof mechanicalStudyDelivery;
  fingerprint?: string;
  clinicalCandidate?: boolean;
};

const caption = /^(?:bảng|table|hình|figure)\s*(?:\d|[.:])/iu;
const numbered = /^((?:\d{1,2}\.){1,4})\s*\p{L}/u;
const contextualHeading = /^(?:[-–•]\s*)?(?:chẩn đoán phân biệt|chẩn đoán xác định|điều kiện áp dụng|dấu hiệu lâm sàng|ngoại lệ|triệu chứng)(?:\s*[:.]|\s*$)/iu;

export function sourceContext<T extends { id:string; page:number; from:number; to:number; text:string }>(
  spans: T[], title: string, prior: string[],
) {
  let headings = [...prior];
  let pendingHeads: string[] | undefined;
  let tablePage = -1;
  const anchors: Evidence[] = [];
  for (const span of spans) {
    const text = span.text;
    if (span.page !== tablePage) pendingHeads = undefined;
    if (span.page !== tablePage && caption.test(text)) tablePage = span.page;
    const match = numbered.exec(text);
    if (match && text.length < 130) {
      const numbering=match[1];
      headings = [...headings.filter(h=> {
        const parent=numbered.exec(h)?.[1];
        return parent && parent!==numbering && numbering.startsWith(parent);
      }), text];
      pendingHeads = undefined;
    } else if (text.length < 100 && contextualHeading.test(text)) {
      headings = [...headings.slice(0, 3), text];
      pendingHeads = undefined;
    }
    const cells = text.split("│").map(s => s.trim());
    const tableCandidate = cells.length >= 2 || /^(?:lây nhiễm\s+không\s+có|thời gian\s+\d.*\d.*tuần)/iu.test(text);
    let row: Evidence["table"];
    if (cells.length >= 2 && cells.every(Boolean)) {
      if (pendingHeads?.length === cells.length) row = { heads: pendingHeads, cells };
      // A header has labels in all data columns. A table is opened by a caption.
      else if (span.page === tablePage && cells.length >= 3 && !/^(?:có|không|\d.*)$/iu.test(cells[1]) &&
        cells.slice(1).every(s => s.length > 5 && s.length < 90 && /\p{L}/u.test(s))) pendingHeads = cells;
    } else {
      pendingHeads = undefined;
    }
    anchors.push({ id: span.id, page: span.page, from: span.from, to: span.to, text,
      headings: [title, ...headings], ...(row ? {table: row} : tableCandidate ? {uncertain: true as const} : {}) });
  }
  return { anchors, headings };
}

// V7 keeps the physical rows. Carry the most recent confirmed schema only
// across contiguous table rows in the same section, never across prose.
type TableRef=Pick<Evidence,"id"|"page"|"from"|"to"|"text">;
export function catalogTables(spans:(Evidence&{owner:string;kind:string})[],margins:ReadonlySet<string>=new Set()){
  const ref=({id,page,from,to,text}:Evidence):TableRef=>({id,page,from,to,text});
  const headers=new Set<string>();
  let current:{owner:string;page:number;caption:TableRef;header?:TableRef;heads?:string[];rows:NonNullable<Evidence["table"]>[]} | undefined;
  for(const span of spans){
    const text=span.text.normalize("NFC").trim();
    if(current&&(span.owner!==current.owner||span.page>current.page+1))current=undefined;
    // A manual exclusion is a boundary, including a manually excluded number.
    if(span.kind==="blank"||span.kind==="excluded"&&margins.has(span.id))continue;
    if(span.kind!=="body"){current=undefined;continue}
    if(/^(?:bảng|table)\s*(?:\d|[.:])/iu.test(text)){
      current={owner:span.owner,page:span.page,caption:ref(span),rows:[]};
      continue;
    }
    if(!current)continue;
    if(/^(?:chú thích|ghi chú|notes?)\s*[:.]/iu.test(text)){
      for(const row of current.rows)row.note=ref(span);
      current=undefined;
      continue;
    }
    const cells=span.text.split("│").map(s=>s.trim());
    if(cells.length<2||!cells.every(Boolean)){current=undefined;continue}
    if(!current.heads){
      if(!cells.every(s=>/\p{L}/u.test(s))||cells.slice(1).some(s=>/^(?:có|không|\d)/iu.test(s))){
        current=undefined;continue;
      }
      current.heads=cells;
      current.header=ref(span);
      current.page=span.page;
      span.kind="table-header";
    }else if(cells.length!==current.heads.length){
      current=undefined;
    }else if(cells.every((s,i)=>s===current!.heads![i])){
      current.header=ref(span);
      current.page=span.page;
      span.kind="table-header";
    }else{
      span.table={heads:current.heads,cells,caption:current.caption,header:current.header};
      headers.add(current.header!.id);
      current.rows.push(span.table);
      current.page=span.page;
    }
  }
  for(const span of spans)if(span.kind==="table-header"&&!headers.has(span.id)){
    span.kind="table-unresolved";
    span.uncertain=true;
  }
}

type Page = Awaited<ReturnType<PDFDocumentProxy["getPage"]>>;
async function recoverDifferentialTable(page:Page) {
  const items=(await page.getTextContent()).items;
  const lines=new Map<number,typeof items>();
  for(const item of items) {
    if (!("str" in item) || !item.str.trim()) continue;
    const y=Math.round(item.transform[5]);
    const row=lines.get(y)??[];
    row.push(item);lines.set(y,row);
  }
  const byText=[...lines].sort(([a],[b])=>b-a).map(([y,row])=>({
    y,row:row.sort((a,b)=>("transform" in a?a.transform[4]:0)-("transform" in b?b.transform[4]:0)),
    text:extractPageText(row).normalize("NFC"),
  }));
  const infect=byText.find(r=>/^lây nhiễm\s+không\s+có$/iu.test(r.text));
  const duration=byText.find(r=>/^thời gian\s+\d/iu.test(r.text));
  if (!infect || !duration || infect.y<=duration.y) return new Map();
  const bands:number[]=[];
  let right=-Infinity;
  for(const item of infect.row) {
    if (!("transform" in item)) continue;
    const x=item.transform[4];
    if (x>right+12) bands.push(x);
    right=Math.max(right,x+item.width);
  }
  if (bands.length!==3) return new Map();
  const cells=(row:typeof infect)=>bands.map((x,i)=>extractPageText(row.row.filter(item=>
    "transform" in item && item.transform[4]>=x-5 && item.transform[4]<(bands[i+1]??Infinity)-5)).normalize("NFC"));
  const title=byText.find(r=>{
    if (!(r.y>infect.y && r.y-infect.y<240)) return false;
    const c=cells(r);
    return !c[0]&&/^viêm lợi\s/iu.test(c[1])&&/^viêm lợi\s/iu.test(c[2])&&c[1]!==c[2];
  });
  const separation=byText.filter(r=>r.y<=(title?.y??0)&&r.y>=duration.y).filter(r=>cells(r).every(Boolean)).length;
  if (!title || separation<4) return new Map();
  const heads=["Dấu hiệu",...cells(title).slice(1)];
  return new Map([["lây nhiễm",{heads,cells:cells(infect)}],["thời gian",{heads,cells:cells(duration)}]]);
}

export async function resolveTables(pdf: PDFDocumentProxy, sections: Section[]) {
  const uncertain=sections.flatMap(s=>s.anchors).filter(a=>a.uncertain && /^(?:lây nhiễm|thời gian)\s/iu.test(a.text));
  for (const page of new Set(uncertain.map(a=>a.page))) {
    const recovered=await recoverDifferentialTable(await pdf.getPage(page));
    for(const span of uncertain.filter(a=>a.page===page)) {
      const name=span.text.toLowerCase().startsWith("lây nhiễm")?"lây nhiễm":"thời gian";
      const aligned=recovered.get(name);
      if (!aligned) continue;
      span.table=aligned;
      delete span.uncertain;
    }
  }
}

const digest=(parts:unknown[])=>createHash("sha256").update(JSON.stringify(parts)).digest("hex");
export async function parseStudySource(pdf: PDFDocumentProxy, documentId: string, sourceMd5: string, catalog=false): Promise<StudySource> {
  const extracted = await extractTextPages(pdf, () => {});
  const study = await prepareStudySource(pdf, extracted, { kind: "quiz", sourceFormat: "layout-v2",
    quizProfile: BOUNDED_QUIZ_PROFILE, executionPlan: NEMOTRON_QUIZ_COVERAGE_PLAN });
  if(catalog){
    // Build the source inventory before allocating any questions. Keys name
    // regions within this immutable PDF rather than benchmark seats.
    const sections:Section[]=[],excluded:StudySource["excluded"]=[];
    let previousChapter="",headings:string[]=[];
    for(const [ordinal,window] of study.semanticPlan.coverage.entries()){
      const chapter=window.section;
      if(previousChapter!==chapter.id)headings=[];
      previousChapter=chapter.id;
      if(window.excluded){
        excluded.push({start:window.startPage,end:window.endPage,reason:window.emptyPages.length?"missing text or OCR":"outside instructional text"});
        continue;
      }
      const key="S"+ordinal, identity=digest(["catalog-v4",documentId,sourceMd5,chapter.id,window.startPage,window.endPage]);
      const spans:Evidence[]=[];
      const missing:number[]=[];
      for(let page=window.startPage;page<=window.endPage;page++){
        const raw=study.pages[page-1].text, eligible=study.materials!.pages[page-1].text;
        if(!extracted[page-1].text.trim()){missing.push(page);continue;}
        let cursor=0;
        for(const line of eligible.split(/\r?\n/)){
          if(!line.trim()) continue;
          const from=raw.indexOf(line,cursor);
          if(from<0){missing.push(page);continue;}
          cursor=from+line.length;
          if(!teachingPassage(line)&&!/^\s*[-–]?\s*(?:\d+\.|bảng|hình|chẩn đoán)/iu.test(line)) continue;
          spans.push({id:digest([identity,page,from,cursor,line]),page,from,to:cursor,text:line,headings:[]});
        }
        if(!spans.some(span=>span.page===page)&&!missing.includes(page))
          excluded.push({start:page,end:page,reason:"no eligible teaching passage"});
      }
      if(!spans.length){excluded.push({start:window.startPage,end:window.endPage,reason:"no addressed instructional text"});continue;}
      const context=sourceContext(spans,chapter.title,headings);
      headings=context.headings;
      sections.push({key,identity,title:chapter.title,group:chapter.id,startPage:window.startPage,endPage:window.endPage,
        missing:[...new Set(missing)],anchors:context.anchors});
    }
    if(!sections.length)throw Error("No addressed source.");
    const classified=new Set([...sections.flatMap(s=>s.anchors.map(a=>a.page).concat(s.missing??[])),
      ...excluded.flatMap(range=>Array.from({length:range.end-range.start+1},(_,i)=>i+range.start))]);
    for(let page=1;page<=extracted.length;page++)if(!classified.has(page))
      excluded.push({start:page,end:page,reason:extracted[page-1].text.trim()?"outside catalog coverage":"missing text or OCR"});
    await resolveTables(pdf,sections);
    return {workflow:"catalog-v4",pages:extracted.length,sections,excluded,groups:study.sections
      .filter(s=>sections.some(r=>r.group===s.id)).map(({id,title})=>({id,title}))};
  }
  const source = await createQuizBudgetInput(study.pages, study.semanticPlan.coverage, study.sections, study.materials?.guides, true);
  const budget = allocateQuizBudget(source, true);
  const { ranges, contract } = await sectionInventory(documentId, sourceMd5, budget,
    study.pages.map(({page,text}) => ({page,text})));
  const indexed = await indexSource({ documentId, sourceMd5, sectionQuiz: contract, quizBudget: budget,
    executionPlan: NEMOTRON_QUIZ_COVERAGE_PLAN, quizProfile: BOUNDED_QUIZ_PROFILE } as Parameters<typeof indexSource>[0], ranges);
  if (indexed.gaps.length > 0) throw new Error("Incomplete source addresses.");
  const groups = budget.sections.map(section => ({id:section.id,title:section.title}));
  let activeGroup = "";
  let headings: string[] = [];
  const sections = indexed.homes.map(home => {
    const group = groups.find(g => g.id === home.chapter);
    if (!group) throw new Error("Invalid source group.");
    if (activeGroup !== group.id) headings = [];
    activeGroup = group.id;
    const context = sourceContext(home.spans, group.title, headings);
    headings = context.headings;
    return { key: String(home.range), title: group.title, group: group.id, anchors: context.anchors };
  }).filter(s => s.anchors.length);
  await resolveTables(pdf,sections);
  if (!sections.length) throw new Error("No readable source.");
  return { pages: extracted.length, groups: groups.filter(g => sections.some(s => s.group === g.id)), sections,
    excluded: budget.ranges.filter(r => r.excluded).map(r => ({start:r.startPage,end:r.endPage,reason:String(r.excluded)})) };
}

export async function indexPdf(bytes: Uint8Array, documentId: string, sourceMd5: string, catalog=false): Promise<StudySource> {
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = getDocument({ data: bytes, isEvalSupported: false, useSystemFonts: false, disableFontFace: true,
    disableAutoFetch: true, useWorkerFetch: false, verbosity: 0 });
  try {
    return await parseStudySource(await task.promise, documentId, sourceMd5,catalog);
  } finally {
    await task.destroy();
  }
}

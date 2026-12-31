import { classifyBank, echoedReasons, gatePassed } from "./section-quiz-roles";
import { teachingPassage } from "../shared/academic-relations";
import { studyMaterials } from "../client/structure";
import { learningSource } from "../client/learning-source";
import { packAssessmentWindows } from "../client/assessment-batches";
import { createQuizBudgetInput } from "../client/quiz-budget-source";
import { allocateQuizBudget } from "../shared/quiz-budget";
import { anchoredDecisionWork, decisionWork, freshDecisionWork, isDecisionWork, isSourceBoundWork, reserveRoles, type Role, type Shard } from "../shared/section-quiz";
import { validateQuestionsV2, validateQuestionSize } from "../shared/quiz";
import { QUESTION_FAMILIES } from "../shared/study-rules";
import type { QuizQuestionV2, ProfessionalNote, SignedMap, MapRecord } from "../shared/types";
import { sectionJudgment, assessmentReview } from "./academic-review";
import { digestOf as hash } from "./chapter-knowledge";
import { hold, type Head } from "./section-quiz-store";
import { signMap } from "./crypto";
import { clinicalNotesForDecision, reviewedDecisionForSeat, type AdmittedClinicalNote } from "./section-quiz-clinical";

export type Span = { id: string; parent: string; page: number; ordinal: number; from: number; to: number; text: string };
type Home = { range: number; chapter: string; spans: Span[]; roles: Role[]; goals: string[]; id: string };
export type Index = { homes: Home[]; spans: Span[]; gaps: string[] };

export function locate(spans: Span[], id: string, quote?: string) {
  const rows = spans.filter(s => s.id === id);
  if (rows.length !== 1) throw hold();
  const span = rows[0], text = quote ?? span.text;
  const at = span.text.indexOf(text);
  if (!valid(text,8,4000) || at < 0 || at !== span.text.lastIndexOf(text)) throw hold();
  return { startPage: span.page, endPage: span.page, excerpt: text, spanId: span.id,
    from: span.from + at, to: span.from + at + text.length };
}

const retrievals = new WeakMap<Span[],Map<string,Span[]>>();
export function retrieve(spans: Span[], query: string, pages: number[], limit = 8) {
  const key = hash([query,pages,limit]);
  const prior = retrievals.get(spans) || new Map<string,Span[]>();
  const hit = prior.get(key);
  if (hit) return hit;
  const words = new Set(norm(query).match(/[\p{L}\p{N}]{3,}/gu) || []);
  const score = (s: Span) => {
    const matches = new Set((norm(s.text).match(/[\p{L}\p{N}]{3,}/gu) || []).filter(w => words.has(w)));
    return matches.size * 3 + Number(pages.some(p => Math.abs(p-s.page) <= 1)) +
      (matches.size && /ngoại lệ|không|trừ khi|tuy nhiên/iu.test(s.text) ? 6 :
        matches.size && /chỉ khi/iu.test(s.text) ? 3 : 0) +
      (new RegExp("(trang|page)\\s+" + s.page + "\\b","iu").test(query) ? 10 : 0);
  };
  const ranked = spans.map(s => ({ s, rank: score(s) })).filter(r => r.rank)
    .sort((a,b) => b.rank - a.rank).slice(0,limit).map(r => r.s);
  if (prior.size < 1200) prior.set(key,ranked);
  retrievals.set(spans,prior);
  return ranked;
}

export async function indexSource(head: Head, shards: Shard[]): Promise<Index> {
  const budget = head.quizBudget, { sections } = budget;
  const pages = shards.flatMap(s => s.pages);
  if (shards.length !== budget.ranges.length || pages.length !== budget.pageCount ||
      pages.some((p,i) => p.page !== i+1 || typeof p.text !== "string") ||
      shards.some((s,i) => s.index !== i || hash(s) !== head.sectionQuiz.shards[i] ||
        s.pages[0]?.page !== budget.ranges[i].startPage || s.pages.at(-1)?.page !== budget.ranges[i].endPage)) throw hold();
  const materials = studyMaterials(pages,sections,"quiz",true);
  const plan = packAssessmentWindows(learningSource(pages,materials.pages,sections,head.executionPlan,"quiz",head.quizProfile));
  const replay = await createQuizBudgetInput(pages,plan.coverage,sections,materials.guides,true);
  if (hash(allocateQuizBudget(replay,true)) !== hash(budget)) throw hold("Văn bản, biên hoặc mục tiêu đã đổi.");
  const gaps: string[] = [];
  const homes: Home[] = [];
  for (const [range,part] of budget.ranges.entries()) {
    const section = sections[part.sectionIndex];
    for (const page of part.emptyPages) gaps.push("Trang " + page + " không đọc được chữ.");
    if (part.excluded) continue;
    const parent = hash([head.documentId,head.sourceMd5,"layout-v2/instruction-1",section.id,section.startPage,section.endPage]);
    const spans: Span[] = [];
    for (const { page,text } of shards[range].pages) {
      let cursor = 0, ordinal = 0;
      // Preserve layout lines, table units and exact half-open UTF-16 addresses.
      const lines = materials.pages[page-1].text.split(/\r?\n/);
      for (const line of lines) {
        if (!line.trim()) continue;
        let from = -1, raw = "";
        for (const match of text.slice(cursor).matchAll(/[^\r\n]+/g)) {
          if (match[0].normalize("NFC") === line) { from = cursor + match.index!; raw = match[0]; break; }
        }
        if (from < 0 || raw.length > 4000) throw hold("Kiểm tra bố cục hoặc đoạn quá dài ở trang " + page);
        cursor = from + raw.length;
        if (!teachingPassage(raw)) continue;
        const id = hash([parent,page,ordinal,from,cursor,"instruction",hash(raw)]);
        spans.push({ parent, page, ordinal: ordinal++, from, to: cursor, text: raw, id });
      }
    }
    if (!spans.length) { gaps.push("Thiếu nội dung ở trang " + part.startPage); continue; }
    const id = hash([parent,spans[0].id,spans.at(-1)!.id]);
    homes.push({ range, chapter: section.id, spans, id, roles: reserveRoles(budget,range,plan.coverage[range].text),
      goals: [...new Set([...(materials.guides.get(section.id)?.objectives || []),...(section.objectives || [])])] });
  }
  if (budget.total < Math.max(1,budget.minimum)) gaps.push("Không đủ quyết định khác nhau để đạt mức tối thiểu.");
  if (budget.academic!.uncoveredRanges.length) gaps.push("Còn phần trọng tâm chưa được phân bổ.");
  return { homes, spans: homes.flatMap(h => h.spans), gaps };
}

export type Stage = "section"|"organize"|"group"|"integrate"|"write"|"blind"|"review"|"duplicate";
export type Unit = { fresh?:true; linked?:boolean; v2?: boolean; sourceBound?: boolean; checkRationale?: boolean; stage: Stage; key: string; input: unknown; batch: string; priority: number };
export type Answers = Map<string,unknown>;
type Decision = { intent: string; premise: string; action: string; role: Role; spans: string[]; selfContained: boolean };
type Reading = { claim: string; conditions: string; exceptions: string; references: string[]; spans: string[]; decisions: Decision[] };
type Group = { name: string; members: string[]; reason: string };
type Integrated = { overview: string; edges: { from: string; to: string; constraint: string }[]; conflicts: string[] };
type Bound = { ordinal:number; slot: string; role: Role; decision: string; objective: string; home: Home; d: Decision; context: unknown; evidence: Span[] };
type Passed = Bound & { credits:Credit[]; potential:string[]; followup?:Unit; question: QuizQuestionV2; proof: string; note?: ProfessionalNote };
const valid = (s: unknown,min = 2,max = 900): s is string => typeof s === "string" && s.trim().length >= min && s.length <= max;
const norm = (s: string) => s.normalize("NFC").trim().toLowerCase().replace(/\s+/gu," ");
const unique = (values: string[]) => new Set(values).size === values.length;
const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every(s => valid(s));
const clinical = (r: Role):r is "Q04"|"Q05" => r === "Q04" || r === "Q05";
const integrated = (r: Role) => r === "Q03" || r === "Q05";
const references = (ids: string[], spans: Span[]) => strings(ids) && ids.length > 0 && unique(ids) &&
  ids.every(id => spans.some(s => s.id === id));
function reading(r: Reading, spans: Span[]) {
  return r && valid(r.claim) && valid(r.conditions) && valid(r.exceptions) && strings(r.references) &&
    references(r.spans,spans) && Array.isArray(r.decisions) && r.decisions.every(d =>
      valid(d.intent) && valid(d.premise) && valid(d.action) && references(d.spans,spans));
}
export function memberships(groups: Group[], ids: string[]) {
  if (!Array.isArray(groups) || !groups.length || groups.length > 2*ids.length ||
      !groups.every(g => valid(g.name) && valid(g.reason,8) && strings(g.members) && g.members.length &&
        unique(g.members) && g.members.every(id => ids.includes(id))) || !unique(groups.map(g => norm(g.name)))) return false;
  return ids.every(id => {
    const owners = groups.filter(g => g.members.includes(id));
    return owners.length && (owners.length === 1 || unique(owners.map(g => norm(g.reason))));
  });
}

type Draft = { question: string; family: string; format: string; options: string[]; key: number[];
  reasons: string[]; explanation: string; sources: { id: string; quote?: string }[]; count?: number; case?: string };
function parseDraft(b: Bound, raw: Draft) {
  const { d, role, evidence } = b;
  if (!raw || !Array.isArray(raw.sources) || raw.sources.length > 8 ||
      !unique(raw.sources.map(s => s.id)) || d.spans.some(id => !raw.sources.some(s => s.id === id)) ||
      !["single_best","select_all","select_n"].includes(raw.format) || !valid(raw.family) ||
      clinical(role) && !valid(raw.case,16)) throw hold();
  const locations = raw.sources.map(s => locate(evidence,s.id,s.quote));
  const first = locations[0];
  if (!first || !b.home.spans.some(s => s.id === first.spanId)) throw hold();
  const source = evidence.map(s => s.text).join("\n");
  const [q] = validateQuestionsV2([{ question: raw.question, options: raw.options, correct_option_ids: raw.key,
    option_explanations: raw.reasons, explanation: raw.explanation, source_excerpt: first.excerpt, selection_count: raw.count ?? null,
    question_family: raw.family, response_type: raw.format, cognitive_demand: role === "Q01" ? "remember" : integrated(role) ? "analyze" : "apply",
    difficulty: role === "Q01" ? "foundational" : integrated(role) ? "advanced" : "intermediate" }],source,
    [raw.format as QuizQuestionV2["responseType"]],[raw.family],first.startPage,first.endPage);
  const question: QuizQuestionV2 = { ...q, id: b.slot, objectiveId: b.slot, sectionId: b.home.chapter, sourceLocations: locations,
    assessmentObjective: d.action, knowledgeTarget: d.intent, assessmentCategory: clinical(role) ? "clinical" : "theory",
    ...(clinical(role) ? { clinicalCase: raw.case } : {}), grounding: "pdf" };
  validateQuestionSize(question);
  return question;
}

export function blind(q: QuizQuestionV2, spans: Span[]) {
  const order = q.options.map((_,i) => i).sort((a,b) => hash([q.id,a]).localeCompare(hash([q.id,b])));
  return { order, input: { question: q.question, clinicalCase: q.clinicalCase, responseType: q.responseType,
    count: q.selectionCount, options: order.map(i => q.options[i]), originals: spans.map(({ id,text,page }) => ({ id,text,page })) } };
}
type Check = { tests?:Test[]; links?:Resolution[]; counterexample?:string; key: number[]; options: { index: number; reason: string; span: string; quote: string }[];
  rival: string; fields: { field: string; span: string; quote: string; reason: string }[]; method?: string;
  role?: Role; goals?: string[]; external?: string; status?: string; reason?: string };
function proofRows(rows: Check["options"], evidence: Span[], size: number) {
  return Array.isArray(rows) && rows.length === size && rows.every((row,i) => row?.index === i &&
    valid(row.reason,8) && valid(row.quote,8) && !!locate(evidence,row.span,row.quote));
}
export function solved(s: Check, q: QuizQuestionV2, order: number[], evidence: Span[]) {
  return s && valid(s.rival,8) && Array.isArray(s.key) && s.key.length === q.correctOptionIds.length &&
    s.key.every(i => Number.isInteger(i) && q.correctOptionIds.includes(order[i])) && new Set(s.key).size === s.key.length &&
    proofRows(s.options,evidence,order.length);
}
const fields = ["subject","quantity","unit","polarity","denominator","conditions","modality","hierarchy","explanation","decision"];
export function reviewed(c: Check, b: Bound, q: QuizQuestionV2, notes: ProfessionalNote[]) {
  if (c?.role !== b.role || !proofRows(c.options,b.evidence,q.options.length) || !Array.isArray(c.fields) ||
      c.fields.length !== fields.length || !fields.every(f => c.fields.some(r => r.field === f &&
        valid(r.reason,8) && valid(r.quote,8) && !!locate(b.evidence,r.span,r.quote)))) throw hold();
  const result = sectionJudgment(c,q,b.evidence.map(s => s.text).join("\n"),notes);
  if (!result.proof || result.issue) throw hold();
  return result;
}


export const linkedWork = "section-v2/goal-link-1";
type Target = { goal:number; phrase:string; subject:string; condition:string; conclusion:string;
  role:Role; page:number; span:string; quote:string };
type Test = { field:"question"|"case"|"option"; condition:string; option:number; selected:boolean;
  conclusion:string; span:string; quote:string; reason:string; change:string; after:number[] };
type Resolution = { goal:number; test:number; accepted:boolean; reason:string; visiblePhrase?:string; target?:Target; evidence?:Test };
type Credit = { goal:string; key:string; relation:string; proof:string };
type History = { current?:ReadonlyMap<string,unknown>; counts?:ReadonlyMap<string,number>; legacy?:boolean; clinical?:AdmittedClinicalNote[];
  publishedManifest?:string };

// Evidence in the same group may be useful context without supporting the decision.
// Locate each approved quote on its own side, then bind removals to that same pair.
function reviewedPair(row:AdmittedClinicalNote, question:QuizQuestionV2, local:string[], peer:string[], removed?:string[]) {
  const cited=row.anchors.filter(a=>
    (!removed || removed.includes(a.span)) && question.sourceLocations?.some(s=>
      s.spanId===a.span && s.startPage===a.page && s.endPage===a.page && s.excerpt.includes(a.quote)));
  return cited.some(a=>local.includes(a.span) && !peer.includes(a.span) &&
    cited.some(b=>peer.includes(b.span) && !local.includes(b.span) &&
      a.quote.normalize("NFC").trim()!==b.quote.normalize("NFC").trim()));
}
const literal=(s:string)=>s.normalize("NFC").replace(/\s+/gu," ").trim();
const goalKey=(chapter:string,goal:string)=>hash([chapter,norm(goal)]);
const concept=(s:string)=>literal(s).replace(/^(?:Phân biệt|Nhận biết|Xác định|Giải thích|Áp dụng|Mô tả)\s+/iu,"").replace(/[.?!]$/u,"");
const phraseIn=(s:string,p:string)=>{
  if(!valid(p) || typeof s!=="string")return false;
  // Match a complete phrase, without folding the case of units or symbols.
  const text=literal(s),part=literal(p);
  let i=text.indexOf(part);
  while(i>=0){
    if(!/[\p{L}\p{N}\p{M}]/u.test((text[i-1]||"")+(text[i+part.length]||"")))return true;
    i=text.indexOf(part,i+1);
  }
  return false;
};

function sourceTarget(b:Bound,row:Target) {
  if(!row || !Number.isInteger(row.goal) || !b.home.goals[row.goal] ||
    ![row.subject,row.condition,row.conclusion,row.phrase,row.span,row.quote].every(s=>valid(s,2,4000)) ||
    row.role!==b.role || !b.d.spans.includes(row.span))return false;
  const source=b.home.spans.find(s=>s.id===row.span);
  if(!source || source.page!==row.page || !phraseIn(b.home.goals[row.goal],row.phrase) ||
    literal(row.phrase)!==concept(b.home.goals[row.goal]) || !phraseIn(row.quote,row.condition) ||
    !phraseIn(row.quote,row.subject) || !phraseIn(row.quote,row.conclusion))return false;
  // Do not allow a fragment that drops a negation, unit or exception.
  const at=source.text.indexOf(row.quote);
  const outside=source.text.slice(0,at)+" "+source.text.slice(at+row.quote.length);
  if(/ngoại lệ|trừ khi|tuy nhiên|ngoại trừ|chỉ khi|unless|except/iu.test(outside))return false;
  return at>=0 && (!at || /[.!?;]\s*$/u.test(source.text.slice(0,at))) &&
    (at+row.quote.length===source.text.length || /[.!?;]$/u.test(row.quote)) &&
    !!locate(b.home.spans,row.span,row.quote);
}


// Ignore only introductory wording. Keep case, comparison signs, units,
// negation, subject and every condition as written.
const assertion=(text:string)=>literal(text)
  .replace(/^(?:Theo (?:nguồn|tài liệu|đoạn trích|PDF)|Căn cứ (?:vào )?(?:nguồn|tài liệu|đoạn trích))[:,]?\s+/u,"")
  .replace(/[.!]$/u,"");
function rationale(a:unknown,b:string,quote:string) {
  if(!valid(a,8,4000))return "missing";
  const x=assertion(a), y=assertion(b);
  const polarity=/(?:^|\s)(?:không|chưa|cấm|trừ|ngoại trừ|sai|never|not)(?:\s|$)/iu;
  if (polarity.test(x)!==polarity.test(y))return "conflict";
  if(x===y)return "same";
  const front=(s:string)=>{
    const m=/^Khi ([^,]+), (.+)$/u.exec(s);
    return m && phraseIn(quote,m[1])?m[2]+" khi "+m[1]:s;
  };
  return front(x)===front(y)?"same":"unresolved";
}
const roleKey=(chapter:string,role:Role)=>hash(["role",chapter,role]);
const roleGoal=(key:string,role:Role)=>hash(["role-goal",key,role]);
function coverage(p:Passed,fresh:boolean){
  const goals=p.credits.map(c=>c.key);
  return fresh?[roleKey(p.home.chapter,p.role),...goals,...goals.map(key=>roleGoal(key,p.role))]:goals;
}

function joinedCredits(b:Bound,q:QuizQuestionV2,targets:Target[],answer:Check,audit:Check,
  solve:ReturnType<typeof blind>,spans:Span[],version:string,witnesses?:Witness[],caseAnchored=false,sourceBound=false,fresh=false) {
  const tests=Array.isArray(answer.tests)?answer.tests:[];
  const resolutions=Array.isArray(audit.links)?audit.links:[];
  const out:Credit[]=[];
  const decisions=new Map<string,string>();
  const stem=[q.question,q.clinicalCase||""];
  const context=b.home.spans.map(s=>s.text).join("\n");
  const parts=literal(q.question).replace(/\?$/u,"").split(" và ");
  let needsAssignment=false;
  const rows: {target:Target; test:Test; resolution?:Resolution}[]=[];
  if(tests.length>64 || targets.length>64 || resolutions.length>64)return [];
  for(const target of targets)for(const test of tests)rows.push({target,test});
  // A focused review may recover a missing old relation, but cannot introduce
  // an option, field or justification absent from the independent solve.
  for(const r of resolutions) {
    if(r?.accepted!==true || !valid(r.reason,12) || !Number.isInteger(r.goal) ||
      resolutions.filter(x=>x?.goal===r.goal).length!==1)continue;
    const target=targets.find(t=>t?.goal===r.goal) || (!targets.length ? r.target : undefined);
    const test=Number.isInteger(r.test) && r.test>=0 ? (tests.length ? tests[r.test] : r.test===0 && r.evidence) : undefined;
    if(target && target.goal===r.goal && test && (!fresh || targets.includes(target) && tests.includes(test)))rows.push({target,test,resolution:r});
  }
  for(const {target:t,test:x,resolution:r} of rows)try{
    if(!x || !sourceTarget(b,t) || !Number.isInteger(x.option) || !Number.isInteger(solve.order[x.option]) ||
       x.condition!==t.condition || x.conclusion!==t.conclusion || t.span!==x.span || t.quote!==x.quote ||
       !valid(x.reason,8) || !valid(x.change,3) || norm(x.condition)===norm(x.change) ||
       !Array.isArray(x.after) || !x.after.length || x.after.length>=q.options.length ||
       x.after.some(i=>!Number.isInteger(i)||!Number.isInteger(solve.order[i])) ||
       new Set(x.after).size!==x.after.length || (q.responseType!=="select_all" && x.after.length!==q.correctOptionIds.length))continue;
    const original=solve.order[x.option], option=q.options[original];
    const surface=x.field==="question"?q.question:x.field==="case"?q.clinicalCase:x.field==="option"?option:undefined;
    const evidence=answer.options[x.option];
    const source=locate(spans,x.span,x.quote);
    const after=x.after.map(i=>solve.order[i]).sort((a,b)=>a-b);
    const visible=[...stem,option];
    const linkedPhrase=visible.some(v=>phraseIn(v,t.phrase));
    const paraphrase=r?.visiblePhrase;
    const visibleGoal=linkedPhrase || !!(r && valid(paraphrase,5) && visible.some(v=>phraseIn(v,paraphrase)) &&
        phraseIn(r.reason,paraphrase) && phraseIn(t.quote,paraphrase));
    const witness={target:t,test:x,option:literal(option),after:after.map(i=>literal(q.options[i])).sort(),source};
    const movedSpelling=caseAnchored && witnesses && x.field==="question" &&
      (fresh ? parts.some((part,i)=>!!clause(part,witness,!i,context,true,true,true))
        : clause(parts[0],witness,true,context,caseAnchored,sourceBound)!==undefined);
    if(fresh && (movedSpelling || parts.length>1 && x.field==="question"))needsAssignment=true;
    const subject=visible.some(v=>phraseIn(v,t.subject)) || !!movedSpelling;
    if(!surface || !phraseIn(surface,x.condition) || !phraseIn(option,x.conclusion) ||
       !subject && (sourceBound || !witnesses || !visible.some(v=>phraseIn(v,commonSubject(t.subject)))) ||
       x.selected!==answer.key.includes(x.option) || x.selected!==q.correctOptionIds.includes(original) ||
       after.includes(original)===x.selected ||
       !valid(answer.counterexample) || !phraseIn(answer.counterexample,x.change) ||
       !phraseIn(evidence.reason,x.condition) || !phraseIn(evidence.reason,x.conclusion) ||
       (fresh?rationale(x.reason,evidence.reason,x.quote)!=="same":x.reason!==evidence.reason) || evidence.span!==x.span || !evidence.quote.includes(x.quote) ||
       !q.sourceLocations?.some(loc=>loc.spanId===x.span && loc.startPage===source.startPage && loc.excerpt.includes(x.quote)))continue;
    const supporting=audit.options[original];
    if(!supporting || supporting.span!==x.span || !supporting.quote.includes(x.quote) ||
       !audit.fields.some(f=>["conditions","decision"].includes(f.field) && f.span===x.span && f.quote.includes(x.quote)))continue;
    // Ambiguous joins require an explicit, uniquely referenced adjudication.
    const matching=tests.filter(v=>v?.condition===t.condition && v.span===t.span && v.conclusion===t.conclusion);
    // A literal match needs two distinct rules, not just two words
    // somewhere in the same quote. Leave implicit rules for adjudication.
    const clauses=t.quote.split(/(?:,|\s+(?:và|còn|hoặc|nhưng|and|whereas|or)\s+)/iu);
    const rule=(condition:string,conclusion:string)=>clauses.filter(c=>phraseIn(c,condition) &&
      phraseIn(c,conclusion) && !/(?:không|chưa|cấm|ngoại lệ|ngoại trừ|trừ khi|unless|except|never|not\b)/iu.test(c));
    const delta=q.options.filter((_,i)=>q.correctOptionIds.includes(i)!==after.includes(i));
    const actual=rule(x.condition,x.conclusion),changed=delta.filter(v=>v!==option);
    if(x.selected && !actual.length && rule(x.change,x.conclusion).length &&
      changed.some(v=>rule(x.condition,v).length))continue;
    const proven=x.selected && literal(option)===literal(x.conclusion) &&
      actual.length===1 && !phraseIn(actual[0],x.change) && changed.length===1 &&
      after.includes(q.options.indexOf(changed[0])) && rule(x.change,changed[0]).length===1 &&
      phraseIn(answer.counterexample,changed[0]) &&
      matching.length===1 && phraseIn(t.quote,t.phrase) && phraseIn(t.quote,x.change) &&
      !/[\n;]/u.test(t.quote) && !/[.!?]\s+\p{L}/u.test(t.quote);
    if(proven && !r && witnesses && !resolutions.some(v=>v?.goal===t.goal && v.accepted!==true) &&
       resolutions.filter(v=>v?.goal===t.goal).length<=1 &&
       !b.home.spans.some(s=>s.id!==x.span && phraseIn(s.text,t.subject) &&
         phraseIn(s.text,x.condition) && !s.text.includes(t.quote)) &&
       !qualification.test(b.home.spans.map(s=>s.text.replace(t.quote,"")).join(" ")) &&
       !qualification.test(t.quote) && rule(x.condition,changed[0]).length===0 && rule(x.change,option).length===0){
      witnesses.push({target:t,test:x,option:literal(option),after:after.map(i=>literal(q.options[i])).sort(),source});
    }
    if(!visibleGoal || !subject)continue;
    const direct=linkedPhrase && proven;
    if(fresh && !direct){
      // A review cannot invent a swap. Each newly selected alternative
      // must have a separate visible rule in the original cited material.
      const cited=q.sourceLocations || [];
      if(!r || !x.selected || actual.length!==1 || !changed.length ||
          !changed.every(v=>after.includes(q.options.indexOf(v)) &&
            cited.some(loc=>phraseIn(loc.excerpt,x.change) && phraseIn(loc.excerpt,v) &&
              !!locate(spans,loc.spanId!,loc.excerpt))))continue;
    }
    if(!direct && (!r || !phraseIn(r.reason,t.subject) || !delta.every(item=>phraseIn(r.reason,item)) || !phraseIn(r.reason,x.condition) || !phraseIn(r.reason,x.conclusion) ||
        !phraseIn(r.reason,t.phrase) || !phraseIn(r.reason,x.change)))continue;
    if(resolutions.filter(v=>v?.goal===t.goal).length>1 ||
      resolutions.some(v=>v?.goal===t.goal && v.accepted!==true))continue;
    const relation=hash([source.spanId,source.from,source.to,x.field,literal(x.condition),original,x.selected,after]);
    const goal=b.home.goals[t.goal],key=goalKey(b.home.chapter,goal);
    const prior=decisions.get(relation);
    if(prior && prior!==key){decisions.set(relation,"conflict");continue;}
    decisions.set(relation,key);
    if(!out.some(v=>v.relation===relation))out.push({goal,key,relation,proof:hash([version,t,x,source,original,after,r])});
  }catch{/* Invalid nested links confer no coverage. */}
  if(fresh && needsAssignment && (!witnesses || !clauseAssignment(q,witnesses,context)))return [];
  return out.filter(v=>decisions.get(v.relation)===v.key).sort((a,b)=>a.key.localeCompare(b.key)||a.relation.localeCompare(b.relation));
}

type Removal={slot:string; range:number; keeper:string;proof?:string};
const orderBySlot=(a:Bound,b:Bound)=>a.home.range-b.home.range || a.ordinal-b.ordinal || a.slot.localeCompare(b.slot);
const signatureOf=(q:QuizQuestionV2)=>hash([literal(q.question),literal(q.clinicalCase||""),q.responseType,
  q.selectionCount,q.options.map(literal).sort(),q.correctOptionIds.map(i=>literal(q.options[i])).sort()]);

type Witness = { target:Target; test:Test; option:string; after:string[]; source: ReturnType<typeof locate> };
type SolvedDecision = { proof:string; scope:string; choices:string; context:string; task:string; relation:string;
  conditions:string; accurate:boolean; rules:Set<string>; anchors:Set<string> };

// Only common nouns may change initial case after a fronted modifier.
const commonSubject=(s:string)=>/^(?:Trạm|Thiết bị|Bộ|Máy|Hệ thống|Động cơ|Người|Nhóm|Bệnh nhân|Đơn vị|Bơm|Phòng|Tổ|Xe|Mạch|Cảm biến|Nhà máy|Cơ sở|Tàu) /u.test(s+" ")
  ? s[0].toLowerCase()+s.slice(1) : s;
const qualification=/(?:ngoại lệ|ngoại trừ|trừ khi|tuy nhiên|chỉ khi|không|chưa|cấm|có thể|ưu tiên|phải|tiêu chuẩn|tương thích|cho phép|quyền|cấp phép|unless|except)/iu;


function evidencedOrdinarySubject(subject:string,context:string) {
  if(!/^\p{Lu}\p{Ll}+(?:[ -]\p{Ll}+)+$/u.test(subject))return false;
  const lower=subject[0].toLocaleLowerCase("vi")+subject.slice(1);
  const sentences=context.normalize("NFC").split(/(?<=[.;!?])\s+|\r?\n/u);
  const names=/(?:^|[^\p{L}\p{M}])(?:tên|định danh|gọi là)(?=$|[^\p{L}\p{M}])/iu;
  if(sentences.some(s=>names.test(s)&&norm(s).includes(norm(subject))))return false;
  return sentences.some(sentence=>sentence.match(/(?:^|[\s,:])(?:mỗi|mọi|từng|các|những)\s+(.+)/iu)?.[1]
    .startsWith(lower+" "));
}
function matchingFrontedVariant(q:QuizQuestionV2,targets:Target[],context:string) {
  if(q.clinicalCase)return;
  for(const t of targets){
    const {subject,condition,phrase}=t;
    if(!evidencedOrdinarySubject(subject,context))continue;
    const lower=subject[0].toLocaleLowerCase("vi")+subject.slice(1), question=literal(q.question);
    for(const marker of ["Khi ","Ở chế độ ","Trong chế độ ","Với điều kiện "]){
      const start=marker+condition+", ", end=" có "+phrase+" nào?";
      if(question===start+subject+end||question===start+lower+end)
        return signatureOf({...q,question:start+subject+end});
    }
  }
}

// Consume the entire clause. Modality is interchangeable only under the
// explicit single selector in the source, never by general synonym matching.
function clause(text:string,w:Witness,first:boolean,context:string,caseAnchored=false,sourceBound=false,fresh=false){
  const {subject,phrase,quote}=w.target,{condition,change,field}=w.test;
  if(field!=="question" || text.split(condition).length!==2)return;
  const forms:string[]=[];
  for(const prep of ["khi ","ở chế độ ","trong chế độ ","với điều kiện "]){
    const end=prep+condition;
    const start=(first?end[0].toUpperCase()+end.slice(1):end)+", ";
    const moved=text.startsWith(start);
    if(!moved && !text.endsWith(" "+end))continue;
    const core=moved?text.slice(start.length):text.slice(0,-end.length-1);
    // Test a case change only within the already anchored, fronted subject.
    // All option, scope, relation and exact source checks remain downstream.
    const canChangeCase=sourceBound ? evidencedOrdinarySubject(subject,context) : /^(?:\p{Lu}\p{Ll}+)(?:[ -]\p{Ll}+)+$/u.test(subject);
    const subjectForms=caseAnchored && moved && canChangeCase
      ? [subject,subject[0].toLowerCase()+subject.slice(1)] : [moved&&!sourceBound?commonSubject(subject):subject];
    const prefix=first?subjectForms.map(value=>value+" ").find(value=>core.startsWith(value)):"";
    if(prefix===undefined)continue;
    const body=core.slice(prefix.length);
    const normal=(first?"có ":"")+phrase+" nào";
    const suffix=" hợp lệ";
    const item=phrase.endsWith(suffix)?phrase.slice(0,-suffix.length):"";
    const permission=item && body==="được phép dùng "+item+" nào";
    if(body!==normal && !permission)continue;
    if(permission){
      if(fresh)continue;
      const sourcePreps=prep.endsWith("chế độ ")?["ở chế độ ","trong chế độ "]:[prep];
      if(!first || qualification.test(context) || !sourcePreps.some(marker=>{
        const rule=subject+" có "+phrase+" "+marker+condition+" là "+w.option+" và "+marker+change+" là ";
        return w.after.some(v=>literal(quote)===rule+v+".");
      }))continue;
    }
    forms.push(hash([subject,normal,prep.endsWith("chế độ ")?"chế độ":prep]));
  }
  return forms.length===1?forms[0]:undefined;
}


// Require a bijection, not one local hit per clause. Removing any chosen
// edge must destroy the matching, otherwise the evidence is ambiguous.
export function uniqueAssignment(edges:number[][]):number[]|undefined {
  const n=edges.length;
  if(!n || n>6 || edges.some(row=>row.some(i=>!Number.isInteger(i)||i<0||i>=n)))return;
  function match(skipRow=-1,skipColumn=-1){
    const owner=Array<number>(n).fill(-1);
    function assign(row:number,seen:Set<number>):boolean{
      for(const col of edges[row]){
        if(seen.has(col) || row===skipRow && col===skipColumn)continue;
        seen.add(col);
        if(owner[col]===-1 || assign(owner[col],seen)){ owner[col]=row;return true; }
      }
      return false;
    }
    for(let row=0;row<n;row++)if(!assign(row,new Set()))return;
    return edges.map((_,i)=>owner.indexOf(i));
  }
  const result=match();
  if(result && !result.some((col,row)=>match(row,col)))return result;
}

function clauseAssignment(q:QuizQuestionV2,rows:Witness[],context:string){
  const parts=literal(q.question).replace(/\?$/u,"").split(" và ");
  if(parts.length!==rows.length || rows.length!==q.correctOptionIds.length ||
      !unique(rows.map(r=>r.option)) || !rows.every(r=>r.target.subject===rows[0].target.subject &&
        q.correctOptionIds.some(i=>literal(q.options[i])===r.option)))return;
  const edges=parts.map((part,i)=>rows.flatMap((w,j)=>clause(part,w,!i,context,true,true,true)?[j]:[]));
  return uniqueAssignment(edges);
}

function decisionEvidence(p:Passed,scope:string,rows:Witness[],answer:Check,audit:Check,order:number[],version:string,
  targets:Target[],draft:Draft,feedback:unknown,caseAnchored=false,sourceBound=false,fresh=false) {
  const q=p.question, options=q.options.map(literal);
  const context=p.home.spans.map(s=>s.text).join("\n");
  const choices=hash([...options].sort());
  const byChoice=options.map((name,i)=>{
    const a=answer.options[order.indexOf(i)],b=audit.options[i];
    return hash([name,q.correctOptionIds.includes(i),literal(q.optionExplanations[i]),
      literal(a.reason),literal(a.quote),literal(b.reason),literal(b.quote)]);
  }).sort();
  const chosen=q.correctOptionIds.map(i=>options[i]);
  const parts=literal(q.question).replace(/\?$/u,"").split(" và ");
  const relations:string[]=[],conditions:string[]=[],tasks:string[]=[];
  const seen=new Set<string>();
  const assignment=fresh?clauseAssignment(q,rows,context):undefined;
  let accurate=true;
  for(const [i,part] of parts.entries()){
    const matches=(fresh?(assignment?[rows[assignment[i]]]:[]):rows).map(w=>({w,core:clause(part,w,!i,context,caseAnchored,sourceBound,fresh)})).filter(x=>x.core);
    if(matches.length!==1)continue;
    const {w,core}=matches[0],x=w.test,t=w.target;
    if(seen.has(w.option) || !chosen.includes(w.option))continue;
    seen.add(w.option);
    tasks.push(core!);
    conditions.push(hash([x.field,literal(x.condition)]));
    relations.push(hash([core,w.option,x.selected,x.field,x.condition,x.conclusion,x.change,w.after,x.reason,literal(t.quote)]));
    if([p.d.action,p.d.premise].some(s=>phraseIn(s,x.change)&&!phraseIn(s,x.condition)))accurate=false;
  }
  const complete=unique(options) && chosen.length===parts.length && seen.size===chosen.length && rows.length===chosen.length;
  const proof=hash([version,p,order,answer,audit,rows,targets,draft,feedback]);
  const task=complete?hash(tasks):"";
  return {proof,scope,choices,task,accurate,conditions:hash(conditions),
    relation:complete?hash([relations,byChoice,q.explanation,p.note]):"",
    context:hash([q.responseType,q.selectionCount,q.clinicalCase,scope]),
    anchors:new Set(targets.map(t=>hash([t.subject,t.phrase,t.condition]))),
    rules:new Set([...(q.sourceLocations||[]).map(s=>literal(s.excerpt)),...rows.map(r=>literal(r.target.quote))])};
}

function sameDecision(a:Passed,b:Passed,x:SolvedDecision,y:SolvedDecision){
  const sameTask=x.task && x.task===y.task;
  const common=[...x.rules].some(r=>y.rules.has(r));
  const shared=[...x.anchors].some(r=>y.anchors.has(r));
  if(!sameTask && !shared && !(common && x.choices===y.choices)){
    if(!common || comparePair(a.question,b.question)==="distinct")return false;
  }
  if(x.task && y.task && (!sameTask || x.conditions!==y.conditions))return false;
  if(!sameTask || !x.relation || x.relation!==y.relation || x.context!==y.context ||
    x.choices!==y.choices || !common)return "hold";
  return true;
}

function consolidate(head:Head,candidates:Passed[],aliases:Removal[],bound:Bound[],drafts:Map<string,QuizQuestionV2>,
    required:Set<string>,proofs:Map<string,SolvedDecision>,domains:Map<string,string>){
  const fresh=head.sectionQuiz.workVersion===freshDecisionWork;
  const groups:Passed[][]=[];
  for(const p of candidates){
    const matches:Passed[][]=[];
    for(const group of groups){
      const pairs=group.map(b=>sameDecision(p,b,proofs.get(p.slot)!,proofs.get(b.slot)!));
      if(pairs.includes("hold") || pairs.some(Boolean) && !pairs.every(Boolean))return;
      if(pairs.every(Boolean))matches.push(group);
    }
    if(matches.length>1)return;
    if(matches.length)matches[0].push(p);
    else groups.push([p]);
  }
  const eligible=groups.map(group=>group.filter(p=>group.length===1 || proofs.get(p.slot)!.accurate));
  if(eligible.some(group=>!group.length))return;
  if(fresh)for(const group of eligible)group.sort((a,b)=>new Set(coverage(b,true)).size-new Set(coverage(a,true)).size || orderBySlot(a,b));
  const kept=eligible.map(group=>group[0]);
  const gaps=()=>{
    const hits=new Set(kept.flatMap(p=>coverage(p,fresh)));
    const missing=[...required].filter(k=>!hits.has(k));
    head.quizBudget.academic!.clinicalTargets.forEach((target,i)=>{
      for(let n=kept.filter(p=>p.home.range===i&&clinical(p.role)).length;n<target;n++)missing.push(i+":"+n);
    });
    return missing;
  };
  for(const [i,group] of eligible.entries()){
    const before=gaps();
    if(!before.length)break;
    const prior=kept[i];
    for(const alt of group.slice(1)){
      kept[i]=alt;
      const after=gaps();
      if(after.length<before.length && after.every(k=>before.includes(k)))break;
      kept[i]=prior;
    }
  }
  const removed:Removal[]=[];
  const slots=new Map(bound.map(b=>[b.slot,b]));
  for(const [i,group] of groups.entries())for(const p of group){
    const winner=kept[i], target=proofs.get(winner.slot)!;
    const ids=aliases.filter(a=>a.keeper===p.slot).map(a=>a.slot);
    if(p!==winner)ids.push(p.slot);
    for(const slot of ids){
      const b=slots.get(slot)!,q=drafts.get(slot)!;
      if(domains.get(slot)!==target.scope || signatureOf(q)!==signatureOf(p.question) ||
        hash(q.options.map(literal).sort())!==target.choices)return;
      const kind=p===winner?"literal":slot===p.slot?"solved":"literal+solved";
      const proof=hash([head.id,head.sectionQuiz,b,q,kind,p.slot,proofs.get(p.slot)!.proof,winner.slot,target.proof]);
      removed.push({slot,range:b.home.range,keeper:winner.slot,proof});
    }
  }
  removed.sort((a,b)=>orderBySlot(slots.get(a.slot)!,slots.get(b.slot)!));
  return {kept:kept.sort(orderBySlot),removed};
}

// Rebuild the decision and its private edge proofs at the signing boundary.
// A new cold graph acquires its own guard. No public field can supply it.
const snapshots=new WeakMap<object,(head:Head)=>boolean>();
function snapshot(value:unknown){
  return hash(JSON.stringify(value,(_,v)=>v instanceof Set || v instanceof Map?[...v]:v));
}

// One conservation check shared by readiness and the publication boundary.
function complete(head:Head,bound:Bound[],kept:Passed[],removed:Removal[],drafts:Map<string,QuizQuestionV2>,required:Set<string>) {
  const {total,limits,minimum,ranges,academic}=head.quizBudget;
  if(!Number.isSafeInteger(total)||!Number.isSafeInteger(minimum)||total>300 || kept.length>total ||
    kept.length<Math.max(1,minimum) || bound.length!==total || limits.length!==ranges.length ||
    limits.some(n=>!Number.isSafeInteger(n)||n<0) || limits.reduce((a,n)=>a+n,0)!==total ||
    !unique(bound.map(b=>b.slot)) || !unique(bound.map(b=>b.decision)) ||
    !unique([...kept,...removed].map(r=>r.slot)) || removed.length!==total-kept.length ||
    !unique(kept.map(p=>signatureOf(p.question))))return false;
  const all=new Map(bound.map(b=>[b.slot,b])), winners=new Map(kept.map(p=>[p.slot,p]));
  for(const k of kept){
    const b=all.get(k.slot);
    if(!b || b.home.range!==k.home.range || k.question.objectiveId!==k.slot ||
       k.question.sectionId!==k.home.chapter || k.decision!==b.decision ||
       hash(k.question)!==hash(drafts.get(k.slot)) || !k.question.verificationStatus)return false;
  }
  for(const e of removed){
    const candidate=drafts.get(e.slot),kept=winners.get(e.keeper);
    if(!candidate || !kept || all.get(e.slot)?.home.range!==e.range ||
       (isDecisionWork(head.sectionQuiz.workVersion)?!e.proof:signatureOf(candidate)!==signatureOf(kept.question)))return false;
  }
  const covered=new Set(kept.flatMap(k=>coverage(k,head.sectionQuiz.workVersion===freshDecisionWork)));
  return [...required].every(k=>covered.has(k)) && limits.every((n,i)=>{
    const items=kept.filter(p=>p.home.range===i);
    return items.length+removed.filter(e=>e.range===i).length===n &&
      items.filter(p=>clinical(p.role)).length>=(academic?.clinicalTargets[i]||0);
  });
}

export function graph(head: Head, index: Index, answers: Answers, notes: ProfessionalNote[] = [], history:History={}) {
  const { homes, spans } = index;
  const pending: Unit[] = [], held = [...index.gaps], bound: Bound[] = [];
  let passed:Passed[]=[],removed:Removal[]=[];
  const scope = head.sectionQuiz.scope;
  const v2 = head.sectionQuiz.version === "section-v2";
  const linked=v2&&!history.legacy;
  const perSlot=new Map<string,Unit[]>(),failed=new Set<string>(),targets=new Map<string,Target[]>();
  const policy=linked && isDecisionWork(head.sectionQuiz.workVersion);
  const sourceBound=policy && isSourceBoundWork(head.sectionQuiz.workVersion);
  const fresh=policy && head.sectionQuiz.workVersion===freshDecisionWork;
  const checkRationale=fresh || policy && head.sectionQuiz.workVersion===decisionWork;
  const caseAnchored=sourceBound || policy && head.sectionQuiz.workVersion===anchoredDecisionWork;
  if(head.sectionQuiz.workVersion!==undefined && !policy)throw hold();
  let recheck:(()=>boolean)|undefined;
  const proofs=new Map<string,SolvedDecision>(),domains=new Map<string,string>();
  const goals=new Map<string,string[]>();
  const used=(key:string)=>answers.has(key)||history.current?.has(key)||history.counts?.has(key);
  const possible=(b:Bound)=>b.home.goals.filter((goal,i)=>{
    const entries=targets.get(b.slot);
    return entries ? entries.some(r=>r.goal===i) : true;
  }).flatMap(g=>{
    const key=goalKey(b.home.chapter,g);
    return fresh?[key,roleGoal(key,b.role)]:[key];
  });
  const drafts = new Map<string,QuizQuestionV2>();
  const byUnit = new Map<string,string>();
  let checking = "";
  const seen = new Set<string>(), required = new Set<string>(), covered = new Set<string>();
  const freshKey = (stage:Stage,input:unknown,version:unknown) => hash([scope,freshDecisionWork,stage,input,version]);
  function ask<T>(stage: Stage, input: unknown, batch: string, priority: number, version: unknown = null) {
    const old=hash([scope,stage,input,version]);
    const changed=linked && ["section","blind","review"].includes(stage);
    const modern=changed?hash([scope,stage,input,[linkedWork,version]]):old;
    if(changed && used(old) && used(modern))held.push("Hai phiên bản bằng chứng chưa đối soát.");
    const key=fresh ? freshKey(stage,input,version) : used(old)?old:modern;
    if (!answers.has(key)) {
      if (checking) byUnit.set(key,checking);
      const unit:Unit={stage,key,input,batch,priority,...(fresh?{fresh:true}:{}),...(v2?{v2:true}:{}),...(key!==old?{linked:true}:{}),
        ...(sourceBound?{sourceBound:true}:{}),...(checkRationale && stage==="write"?{checkRationale:true}:{})};
      if(checking && (stage==="blind"||stage==="review"))perSlot.set(checking,[unit]);
      if (!pending.some(p => p.key === key)) pending.push(unit);
      return;
    }
    return answers.get(key) as T;
  }
  function requireGoal(chapter:string,goal:string){
    const known=goals.get(chapter)||[], prior=known.find(g=>norm(g)===norm(goal));
    if(linked && prior && literal(prior)!==literal(goal))held.push("Mục tiêu khác cách viết cần được đối chiếu.");
    if(!prior)known.push(goal);
    goals.set(chapter,known);
    required.add(goalKey(chapter,goal));
  }
  if(linked)for(const section of head.quizBudget.sections)
    for(const goal of section.objectives||[])requireGoal(section.id,goal);
  const readings = new Map<string,Reading>();
  const reviewedSeats = new Set<string>();
  const clinicalNotes = history.clinical || [];
  const sections = homes.map(h => {
    const plan = head.quizBudget.sections[head.quizBudget.ranges[h.range].sectionIndex];
    h.goals.forEach(g => requireGoal(h.chapter,g));
    if(fresh){
      if(plan.id!==h.chapter || h.roles.length!==head.quizBudget.limits[h.range])throw hold();
      for(const role of h.roles)required.add(roleKey(h.chapter,role));
    }
    const r = ask<Reading>("section",{ id:h.id, title:plan.title, goals:h.goals, roles:h.roles, originals:h.spans },h.id,5);
    if (r !== undefined) {
      if (!reading(r,h.spans) || r.decisions.length !== h.roles.length ||
          r.decisions.some((d,i) => d.role !== h.roles[i])) held.push("Thiếu căn cứ hoặc mục tiêu ở " + plan.title);
      else if(!linked)readings.set(h.id,r);
      else {
        const decisions=r.decisions.map((row,ordinal)=>{
          const {targets:links,...observed}=row as Decision & {targets?:Target[]};
          const restored=clinical(observed.role) && reviewedDecisionForSeat(clinicalNotes,observed.role,h.chapter,h.range,ordinal,h.spans);
          const seat=hash([scope,head.id,h.range,ordinal]);
          if(restored)reviewedSeats.add(seat);
          const d=restored || observed;
          if(links!==undefined)targets.set(seat,Array.isArray(links)&&links.length<=64?
            links.filter(x=>{try{return sourceTarget({home:h,role:d.role,d} as Bound,x);}catch{return false;}}):[]);
          if(fresh)for(const t of targets.get(seat)||[])required.add(roleGoal(goalKey(h.chapter,h.goals[t.goal]),d.role));
          return d;
        });
        readings.set(h.id,{...r,decisions});
      }
    }
    return { id:h.id, reading:r };
  });
  let groups: Group[] | undefined;
  const developed = new Map<string,Reading>();
  if (readings.size === homes.length && homes.length) {
    const org = ask<{groups: Group[]}>("organize",{ sections: sections.map(({id,reading:r}) =>
      ({ id,claim:r!.claim,conditions:r!.conditions,exceptions:r!.exceptions,references:r!.references })) },"all",0);
    if (org !== undefined) {
      if (!memberships(org.groups,homes.map(h => h.id))) held.push("Chưa xác nhận được thành viên nhóm.");
      else groups = org.groups;
    }
    for (const g of groups || []) {
      const records = g.members.map(id => readings.get(id)!);
      const ids = new Set(records.flatMap(r => [...r.spans,...r.decisions.flatMap(d => d.spans)]));
      const originals = spans.filter(s => ids.has(s.id));
      const r = ask<Reading>("group",{ group:g,records,originals },g.name,2);
      if (r !== undefined) {
        if (!reading(r,originals) || r.references.length) held.push("Còn phụ thuộc chưa rõ trong nhóm " + g.name);
        else developed.set(g.name,r);
      }
    }
  }
  let overview: Integrated | undefined;
  if (groups && developed.size === groups.length) {
    const records = [...developed].map(([name,r]) => ({ name,claim:r.claim,conditions:r.conditions,
      exceptions:r.exceptions,spans:r.spans }));
    const result = ask<Integrated>("integrate",{ records, originals:spans.filter(s => records.some(r => r.spans.includes(s.id))) },"all",0);
    if (result !== undefined) {
      if (!valid(result.overview,8,4000) || !Array.isArray(result.edges) ||
          !result.edges.every(e => developed.has(e.from) && developed.has(e.to) && e.from !== e.to && valid(e.constraint,6)) ||
          !strings(result.conflicts) || result.conflicts.length) held.push("Còn xung đột chưa giải quyết trong tài liệu.");
      else overview = result;
    }
  }
  for (const section of head.quizBudget.sections)
    for (const goal of section.objectives || []) required.add(hash([section.id,norm(goal)]));
  for (const h of homes) {
    const reading = readings.get(h.id);
    if (!reading) continue;
    for (const [ordinal,d] of reading.decisions.entries()) {
      const role = h.roles[ordinal], slot = hash([scope,head.id,h.range,ordinal]);
      checking = slot;
      const objective = hash([h.chapter,norm(d.intent)]);
      const decision = hash([objective,role,norm(d.premise),norm(d.action),d.spans.slice().sort()]);
      if (seen.has(decision)) { held.push("Trùng quyết định trong kế hoạch."); continue; }
      seen.add(decision);
      const group = groups?.find(g => g.members.includes(h.id));
      const local = group && developed.get(group.name);
      const early = role === "Q01" && d.selfContained === true && !reading.references.length;
      if(fresh && role==="Q01" && !early){held.push("Mục còn phụ thuộc chưa giải quyết cho Q01.");continue;}
      if (!early && !local || integrated(role) && !overview) continue;
      const adjacent = (e: Integrated["edges"][number]) => e.from === group?.name || e.to === group?.name;
      const edges = overview?.edges ?? [];
      const first = edges.findIndex(adjacent);
      const firstEdge = first < 0 ? undefined : edges[first];
      const seat = {range:h.range,ordinal,hasReviewedDecision:reviewedSeats.has(slot)};
      const freshQ05 = fresh && role === "Q05";
      const search = freshQ05 && seat.hasReviewedDecision;
      let allowed = clinicalNotes;
      if (freshQ05) {
        // Never combine the restored seat from one appraisal with another row's anchors.
        const seats = clinicalNotes.filter(n => n.reviewedDecision?.range === h.range && n.reviewedDecision.ordinal === ordinal);
        allowed = clinicalNotes.filter(n => n.role === role && n.chapter === h.chapter && n.decision === decision);
        if (allowed.length > 1 || (seats.length && (!search || seats.length !== 1 || seats[0] !== allowed[0]))) {
          held.push("Chưa xác nhận được một quyết định Q05 duy nhất cho vùng " + (h.range+1)); continue;
        }
      }
      const candidate = (edge: typeof firstEdge) => {
        const other = edge && groups?.find(g => g.name === (edge.from === group?.name ? edge.to : edge.from));
        const peer = other && developed.get(other.name);
        if (integrated(role) && (!peer || !other?.members.some(id => !group!.members.includes(id)))) return;
        const ids = new Set([...d.spans,...reading.spans,...(!early && local ? local.spans : []),
          ...(integrated(role) && peer ? peer.spans : [])]);
        const primary = spans.filter(s => ids.has(s.id));
        const professional = v2 && clinical(role)
          ? clinicalNotesForDecision(allowed,role,h.chapter,decision,primary,local?.spans || [],role==="Q05" ? peer?.spans || [] : [],seat)
          : [];
        return {edge,peer,ids,primary,professional};
      };
      let selected = candidate(firstEdge), ambiguous = false;
      if (search && first >= 0) {
        // Count occurrences, including repeated edges. Never qualify a peer with retrieved extras.
        let independent = !!selected;
        if (!selected?.professional.length) selected = undefined;
        for (let i=first+1; i<edges.length; i++) {
          const e = edges[i];
          if (!adjacent(e)) continue;
          const next = candidate(e);
          if (!next) continue;
          independent = true;
          if (!next.professional.length) continue;
          if (selected) { ambiguous = true; break; }
          selected = next;
        }
        if (!selected && independent) {
          held.push("Chưa có đối chiếu chuyên môn hợp lệ cho Q05 · vùng " + (h.range+1)); continue;
        }
        if (ambiguous && selected?.edge !== firstEdge) {
          held.push("Có nhiều liên kết phù hợp cho Q05 · vùng " + (h.range+1)); continue;
        }
      }
      if (!selected) { held.push("Thiếu hai nhóm độc lập cho " + role); continue; }
      const {edge,peer,ids,primary} = selected;
      const extra = retrieve(spans,d.intent+" "+d.premise+" "+reading.references.join(" "),primary.map(s=>s.page),5);
      const evidence = [...primary,...extra.filter(s => !ids.has(s.id))];
      const context = early ? reading : integrated(role) ? { local,peer,overview,edge } : local;
      const professional = !v2 && clinical(role) ? notes.filter(n => evidence.some(s => s.text.includes(n.pdfQuote))) : selected.professional;
      const writeInput = (feedback:unknown) => ({ slot:hash([scope,h.range,ordinal]),role,d,context,originals:evidence,notes:professional,families:QUESTION_FAMILIES,feedback });
      if (ambiguous) {
        // Preserve only a previously recorded default request. Counts alone cannot identify it.
        const original = freshKey("write",writeInput(undefined),null);
        if (!answers.has(original) && !history.current?.has(original)) {
          held.push("Có nhiều liên kết phù hợp cho Q05 · vùng " + (h.range+1)); continue;
        }
      }
      const b = { ordinal,slot,objective,decision,role,home:h,d,context,evidence };
      bound.push(b);
      if(policy)domains.set(slot,hash([h.chapter,role,group?.name,integrated(role)?edge:null,
        reading.conditions,reading.exceptions,reading.references,local?.conditions,local?.exceptions,
        primary.map(s=>literal(s.text)),professional]));
      if (clinical(role) && !professional.length) { held.push("Chưa có đối chiếu chuyên môn hợp lệ cho " + role + " · vùng " + (h.range+1) + ". Cần kiểm tra nguồn, quyền sử dụng và phạm vi áp dụng."); continue; }
      const reviewedRow = freshQ05 && !history.publishedManifest ? allowed[0] : undefined;
      let feedback: unknown;
      for (let round=0; round<=2; round++) {
        if(linked && round)drafts.delete(slot);
        const input = writeInput(feedback);
        const draft = ask<Draft>("write",input,role + ":" + (early ? h.id : group?.name),early ? 1 : 3);
        if (draft === undefined) break;
        try {
          const prior = feedback as { field?: string; draft?: Draft } | undefined;
          if (prior?.field === "rationale" && prior.draft) {
            const fixed = ({explanation:_e,reasons:_r,...rest}:Draft) => rest;
            if (!draft || hash(fixed(prior.draft)) !== hash(fixed(draft))) {
              if (checkRationale) { failed.add(slot); break; }
              throw hold();
            }
          }
          if (v2 && !gatePassed(role,draft,fresh)) throw hold();
          const question = parseDraft(b,draft);
          if (reviewedRow && !reviewedPair(reviewedRow,question,local!.spans,peer!.spans)) throw hold();
          if (integrated(role) && !question.sourceLocations!.some(s => peer!.spans.includes(s.spanId!) &&
              !local!.spans.includes(s.spanId!))) throw hold();
          const echoes = checkRationale ? echoedReasons(question.options,question.optionExplanations) : [];
          if (echoes.length) {
            feedback = {round:round+1,draft,field:"rationale",
              reason:"Giải thích bằng dữ kiện và vì sao mỗi lựa chọn đúng hoặc sai. Không nhắc lại lựa chọn. Sửa các vị trí (từ 1): "+
                echoes.map(index=>index+1).join(", ")+". Giữ nguyên đề, lựa chọn, khóa và chứng cứ."};
            if (round === 2) failed.add(slot);
            continue;
          }
          drafts.set(slot,question);
          const blindEvidence = retrieve(spans,question.question + " " + question.options.join(" "),[question.startPage],8);
          const solveSpans = [...blindEvidence,...primary.filter(s => !blindEvidence.includes(s))];
          const solve = blind({...question,id:input.slot},solveSpans);
          if (v2 && question.responseType !== "select_n") delete (solve.input as {count?:number}).count;
          if(fresh && clinical(role))Object.assign(solve.input,{
            external:professional.map(({id,support,limitation,applicability})=>({id,support,limitation,applicability}))});
          const answer = ask<Check & { ambiguity?: string; counterexample?: string; exceptions?: string; explanation?: string }>(
            "blind",solve.input,fresh?"blind:"+role:"blind",4,[input.slot,question.correctOptionIds,question.sourceLocations,...(v2 ? [solve.order,head.sectionQuiz.proof] : [])]);
          if (answer === undefined) break;
          if (!solved(answer,question,solve.order,solveSpans)) {
            if(linked && Array.isArray(answer?.key) && answer.key.length===question.correctOptionIds.length &&
              unique(answer.key.map(String)) && answer.key.every(i=>Number.isInteger(i)&&question.correctOptionIds.includes(solve.order[i]))){
              failed.add(slot);break;
            }
            if (v2) { held.push("Lời giải độc lập bất đồng hoặc thiếu chứng cứ cho " + role); break; }
            throw hold();
          }
          // A later exception can defeat an early proof. Withhold the final
          // judgment until integration, binding its constraints to this review.
          if (!overview) break;
          if (v2 && (!valid(answer.counterexample,8) || !valid(answer.exceptions,4) || !valid(answer.ambiguity,4))) throw hold();
          // Without direct agreement on every rationale the independent
          // field judgment remains necessary, even for an exact key match.
          const issues: string[] = [];
          if (v2) {
            if (answer.status === "hold") { held.push("Lời giải còn mơ hồ cho " + role); break; }
            if (answer.role !== role) issues.push("role");
            if (answer.status !== "accept" || !answer.fields?.length) issues.push("proof");
            if (clinical(role) && (!fresh || !professional.some(n=>n.id===answer.external)))issues.push("external-applicability");
            if (!linked && h.goals.length && !answer.goals?.some(g => h.goals.some(goal => norm(goal) === norm(g)))) issues.push("coverage");
            if(fresh){
              const proof=question.sourceLocations!.map(s=>s.excerpt).join("\n");
              const summary=rationale(answer.explanation,question.explanation,proof);
              if(summary!=="same")issues.push("explanation");
              let conflict=summary==="conflict";
              answer.options.forEach((o,i)=>{
                const original=solve.order[i];
                const comparison=rationale(o.reason,question.optionExplanations[original],o.quote);
                const sameAnchor=question.sourceLocations!.some(s=>s.spanId===o.span &&
                  (s.excerpt.includes(o.quote)||o.quote.includes(s.excerpt)));
                if(comparison==="conflict")conflict=true;
                if(comparison!=="same" || !sameAnchor)issues.push("option-"+original);
              });
              if(conflict){held.push("Lý do đối lập dù cùng khóa cho "+role);break;}
            }else{
              if (answer.explanation !== question.explanation) issues.push("explanation");
              answer.options.forEach((o,i) => {
                if (o.reason !== question.optionExplanations[solve.order[i]]) issues.push("option-" + solve.order[i]);
              });
            }
          }
          const reviewInput=(list:string[])=>({ ...(v2 ? {issues:list} : {}), integratedContext:overview,role,d,question:{ ...question,id:input.slot,objectiveId:input.slot },answer,order:solve.order,originals:evidence,
            goals:h.goals,notes:professional,fields });
          const priorIssues=issues.slice();
          if(linked && h.goals.length && !(Array.isArray(answer.goals) && answer.goals.some(g=>valid(g)&&h.goals.some(goal=>norm(goal)===norm(g))))){
            const before=priorIssues.findIndex(i=>i==="explanation"||i.startsWith("option-"));
            priorIssues.splice(before<0?priorIssues.length:before,0,"coverage");
          }
          const priorReview=!fresh && linked && priorIssues.length && used(hash([scope,"review",reviewInput(priorIssues),null]));
          if(priorReview)issues.splice(0,issues.length,...priorIssues);
          const audit = v2 && !issues.length ? { ...answer,...(linked?{links:undefined}:{}),key:answer.key.map(i=>solve.order[i]),
            options:solve.order.map((_,i) => ({...answer.options[solve.order.indexOf(i)], index:i})) }
            : ask<Check & {ablations?: {span:string;impact:string}[]}>("review",linked&&!priorReview?{...reviewInput(issues),targets:targets.get(slot)||[]}:reviewInput(issues),fresh?"review:"+role:"review",4);
          if (audit === undefined) break;
          if (audit.status === "hold") { if(linked){failed.add(slot);break;} held.push("Đối chiếu độc lập chưa đủ bằng chứng cho " + role); break; }
          if (audit.status === "repair" && valid(audit.reason)) {
            feedback = { round:round+1,draft,field:audit.method,reason:audit.reason };
            if (round === 2) {if(linked)failed.add(slot);else held.push("Đã hết lượt sửa " + role);}
            continue;
          }
          if (v2 && integrated(role)) {
            const rows = (audit as {ablations?: {span:string;impact:string}[]}).ablations;
            if (!Array.isArray(rows) || rows.length !== 2 || !unique(rows.map(r => r.impact)) ||
                !rows.every(r=>valid(r.impact,8)) ||
                !rows.some(r=>local!.spans.includes(r.span) && !peer!.spans.includes(r.span)) ||
                !rows.some(r=>peer!.spans.includes(r.span) && !local!.spans.includes(r.span))) throw hold();
            if (reviewedRow && !reviewedPair(reviewedRow,question,local!.spans,peer!.spans,rows.map(r=>r.span))) throw hold();
          }
          const judgment = reviewed(audit,b,question,professional);
          if (!linked && audit.goals && strings(audit.goals)) for (const g of audit.goals)
            if (h.goals.includes(g) || v2 && h.goals.some(goal=>norm(goal)===norm(g))) covered.add(hash([h.chapter,norm(g)]));
          const note = professional.find(n => n.id === judgment.external);
          if (note) {
            question.professionalCheck = judgment.professionalCheck;
            question.externalSources = [note];
          }
          question.verificationStatus = round ? "repaired" : "verified";
          validateQuestionSize(question);
          const baseProof=hash([b.decision,question,answer,audit]);
          const proofVersion=hash([head.id,scope,head.sectionQuiz.revision,h.chapter,h.id,group?.name,h.range,ordinal,
            slot,role,b.decision,question,solve.order,solveSpans,baseProof]);
          const evidenceRows=targets.get(slot)||[];
          let witnesses:Witness[]|undefined=policy?[]:undefined, finalAudit:Check=audit;
          let credits=linked?joinedCredits(b,question,evidenceRows,answer,audit,solve,solveSpans,proofVersion,witnesses,caseAnchored,sourceBound,fresh):[];
          let followup:Unit|undefined;
          const potential=possible(b);
          if(linked && potential.some(k=>!credits.some(c=>c.key===k || fresh && roleGoal(c.key,role)===k)) && (!issues.length || priorReview) && !audit.links){
            // Stable across changes in the other representatives or the order of their replies.
            const input={issues:["goal-link-1"],role,d,goals:h.goals,targets:evidenceRows,question:{...question,id:hash([scope,h.range,ordinal]),objectiveId:hash([scope,h.range,ordinal])},
              answer,order:solve.order,originals:evidence,fields,integratedContext:overview,notes:professional};
            const key=hash([scope,"review",input,[fresh?freshDecisionWork:linkedWork,proofVersion]]);
            if(answers.has(key)){
              const result=answers.get(key) as Check;
              if(result?.status==="accept" && Array.isArray(result.links)){
                try {
                  reviewed(result,b,question,professional);
                  const recovered=policy?[] as Witness[]:undefined;
                  credits=joinedCredits(b,question,evidenceRows,answer,result,solve,solveSpans,hash([proofVersion,result]),recovered,caseAnchored,sourceBound,fresh);
                  finalAudit=result;
                  witnesses=recovered;
                } catch {
                  // This review can supply the missing link only. Invalid
                  // evidence does not reopen drafting or renew its quota.
                }
              }
            } else followup={stage:"review",key,input,v2:true,linked:true,batch:fresh?"links:"+role:"links",priority:4,...(fresh?{fresh:true as const}:{}),
              ...(sourceBound?{sourceBound:true}:{})};
          }
          const pass={...b,question,note,credits,potential,followup,proof:linked?hash([proofVersion,credits]):baseProof};
          if(witnesses)proofs.set(slot,decisionEvidence(pass,domains.get(slot)!,witnesses,answer,finalAudit,solve.order,proofVersion,evidenceRows,draft,feedback,caseAnchored,sourceBound,fresh));
          passed.push(pass);
          break;
        } catch {
          feedback = { draft, round:round+1, reason:"Kiểm lại dạng câu, tập đáp án và từng chứng cứ gốc." };
          if (round === 2) {if(linked)failed.add(slot);else held.push("Chưa đủ kiểm chứng cho " + role + " ở trang " + h.spans[0].page);}
        }
      }
    }
  }
  if(linked) {
    const groups=new Map<string,Bound[]>();
    const delayed=pending.some(p=>p.stage!=="blind" && p.stage!=="review");
    if(fresh && !delayed && (drafts.size!==head.quizBudget.total || !overview))held.push("Chưa đủ bản nháp hợp lệ để giải độc lập.");
    const blocked=classifyBank([...drafts.values()]);
    const tasks=new Set(pending.map(p=>p.key));
    for(let i=pending.length-1;i>=0;i--)if(["blind","review"].includes(pending[i].stage))pending.splice(i,1);
    const candidates=new Map(passed.map(p=>[p.slot,p]));
    passed.length=0;
    for(const b of bound){
      const q=drafts.get(b.slot);
      if(!q)continue;
      const stem=hash([norm(q.question),norm(q.clinicalCase||"")]);
      const cluster=groups.get(stem)||[];
      cluster.push(b);groups.set(stem,cluster);
    }
    const request=(b:Bound)=>{
      for(const unit of perSlot.get(b.slot)||[])if(tasks.has(unit.key) && !pending.some(u=>u.key===unit.key))pending.push(unit);
    };
    const chosen=new Map<Bound[],Passed>();
    for(const group of groups.values()){
      const fronted=sourceBound?group.map(b=>matchingFrontedVariant(drafts.get(b.slot)!,targets.get(b.slot)||[],b.home.spans.map(s=>s.text).join("\n"))):[];
      const maySplit=group.length>1 && fronted.length===group.length && !!fronted[0] && fronted.every(x=>x===fronted[0]) &&
        group.every(b=>blocked.get(b.slot)!=="conflict" && domains.get(b.slot)===domains.get(group[0].slot));
      const parts=new Map<string,Bound[]>();
      for(const b of group){
        const key=maySplit?signatureOf(drafts.get(b.slot)!):"unchanged", part=parts.get(key)||[];
        part.push(b);parts.set(key,part);
      }
      for(const cluster of parts.values()){
        cluster.sort(orderBySlot);
        const signature=signatureOf(drafts.get(cluster[0].slot)!);
        if(cluster.some(b=>blocked.get(b.slot)==="conflict" || policy && domains.get(b.slot)!==domains.get(cluster[0].slot) || signatureOf(drafts.get(b.slot)!)!==signature)){
          held.push("Cùng đề nhưng khác khóa hoặc điều kiện. Giữ toàn nhóm.");continue;
        }
        const winner=cluster.map(b=>candidates.get(b.slot)).find(p=>!!p);
        if(winner){chosen.set(cluster,winner);continue;}
        const next=cluster.find(b=>!failed.has(b.slot) && perSlot.get(b.slot)?.length);
        if(!delayed && overview && next)request(next);
        else if(!delayed && !next)held.push("Chưa có câu đại diện đủ chứng cứ.");
      }
    }
    if(overview && !delayed && groups.size<Math.max(1,head.quizBudget.minimum))
      held.push("Số quyết định khác nhau dưới mức tối thiểu.");
    if(held.length && !delayed)pending.length=0;
    const missing=()=>{
      const hits=new Set([...chosen.values()].flatMap(p=>coverage(p,fresh)));
      return [...required].filter(id=>!hits.has(id));
    };
    if(overview && !pending.length && !held.length){
      // Prefer a proven substitute only if no existing coverage is lost.
      for(const [cluster,winner] of chosen){
        const before=missing();
        if(!before.length)break;
        for(const b of cluster){
          const alt=candidates.get(b.slot);
          if(!alt || alt===winner)continue;
          chosen.set(cluster,alt);
          const after=missing();
          if(after.length<before.length && after.every(id=>before.includes(id)))break;
          chosen.set(cluster,winner);
        }
      }
      const needs=missing();
      if(needs.length){
        for(const [cluster,winner] of chosen){
          if(winner.followup && winner.potential.some(k=>needs.includes(k))){
            if(!pending.some(p=>p.key===winner.followup!.key))pending.push(winner.followup);
            continue;
          }
          const other=cluster.find(b=>b.slot!==winner.slot && !failed.has(b.slot) &&
            (candidates.get(b.slot)?.followup || perSlot.get(b.slot)?.length) && possible(b).some(k=>needs.includes(k)) &&
            winner.credits.every(x=>possible(b).includes(x.key) || [...chosen.values()].some(p=>p!==winner && p.credits.some(c=>c.key===x.key))));
          if(other){
            const followup=candidates.get(other.slot)?.followup;
            if(!followup)request(other);
            else if(!pending.some(u=>u.key===followup.key))pending.push(followup);
          }
        }
        if(!pending.length)held.push("Còn mục tiêu chương chưa có chứng cứ trên câu được giữ.");
      }
    }
    for(const [cluster,winner] of chosen){
      passed.push(winner);
      for(const loser of cluster)if(loser.slot!==winner.slot)removed.push({slot:loser.slot,range:loser.home.range,keeper:winner.slot});
    }
    passed.sort(orderBySlot);
    if(policy && overview && !pending.length && !held.length){
      const originals=passed,aliases=removed;
      const resolve=()=>consolidate(head,originals,aliases,bound,drafts,required,proofs,domains);
      const result=resolve();
      if(!result)held.push("Chưa phân biệt được các quyết định bằng chứng cứ độc lập.");
      else {
        passed=result.kept;
        removed=result.removed;
        const decision=snapshot(result);
        recheck=()=>decision===snapshot(resolve());
        const hits=new Set(passed.flatMap(p=>coverage(p,fresh)));
        // A credit available only on a discarded member still needs a real
        // review of an eligible candidate, under its existing work key.
        for(const p of originals)if(p.followup && p.potential.some(k=>required.has(k)&&!hits.has(k)) &&
          !pending.some(u=>u.key===p.followup!.key))pending.push(p.followup);
      }
    }
    if(!pending.length && !held.length && !complete(head,bound,passed,removed,drafts,required))
      held.push("Chưa đối soát được số câu và chứng cứ theo từng vùng.");
  } else if (v2) {
    const blocked = classifyBank([...drafts.values()]);
    for (const [slot,target] of blocked) {
      held.push(target === "conflict" ? "Cùng đề khác khóa. Giữ toàn nhóm." : "Câu trùng đã gộp. Cần kiểm tra mục tiêu còn thiếu.");
      const at = passed.findIndex(p=>p.slot === slot);
      if (at >= 0) passed.splice(at,1);
    }
    const drafting = pending.some(u => !["blind","review","duplicate"].includes(u.stage));
    for (let i=pending.length-1;i>=0;i--) {
      const u = pending[i];
      if (["blind","review"].includes(u.stage) && (!overview || drafting || blocked.has(byUnit.get(u.key) || "")))
        pending.splice(i,1);
    }
  }
  if (!policy && overview && (linked || passed.length === head.quizBudget.total) && !pending.length) {
    if (!linked && [...required].some(key => !covered.has(key))) held.push("Thiếu mục tiêu chương sau đối chiếu.");
    for (let i=0;i<passed.length;i++) for (let j=0;j<i;j++) {
      const a = passed[i], b = passed[j];
      const comparison = comparePair(a.question,b.question);
      if (comparison === "duplicate") held.push("Trùng câu hoặc xung đột khóa. Giữ lại mục tiêu chưa đạt.");
      if (comparison === "ambiguous" && v2 && norm(a.d.premise) === norm(b.d.premise) && norm(a.d.action) === norm(b.d.action)) held.push("Quyết định trùng.");
      if (comparison === "ambiguous" && !v2) {
        const result = ask<{ distinct: boolean; reason: string }>("duplicate",
          { left:a.question,right:b.question },"duplicate",6);
        if (result !== undefined && (result.distinct !== true || !valid(result.reason,12))) held.push("Chưa phân biệt được hai quyết định.");
      }
    }
  }
  const result={ publishedManifest:history.publishedManifest,
    pending:pending.sort((a,b) => a.priority-b.priority), passed,bound,held,overview,developed,readings,linked,goals,required,removed,drafts,
    ready: !!overview && !pending.length && !held.length && (linked?complete(head,bound,passed,removed,drafts,required):passed.length === head.quizBudget.total) };
  if(policy && result.ready && recheck){
    const evidence=snapshot([head,result,answers,notes,index]);
    snapshots.set(result,current=>evidence===snapshot([current,result,answers,notes,index]) && !!recheck?.());
  }
  return result;
}

const words = (s: string) => new Set(norm(s).match(/[\p{L}\p{N}]+/gu) || []);
export function comparePair(a: QuizQuestionV2,b: QuizQuestionV2) {
  if (norm(a.question) === norm(b.question) && norm(a.clinicalCase || "") === norm(b.clinicalCase || "")) return "duplicate";
  const x = words(a.question), y = words(b.question);
  const common = [...x].filter(w => y.has(w)).length;
  const answer = (q: QuizQuestionV2) => q.correctOptionIds.map(i => norm(q.options[i])).sort().join("|");
  return common >= .8 * Math.max(x.size,y.size) || answer(a) === answer(b) &&
    (a.sourceExcerpt === b.sourceExcerpt || norm(a.assessmentObjective || "") === norm(b.assessmentObjective || "")) ? "ambiguous" : "distinct";
}

export function publication(head: Head, g: ReturnType<typeof graph>) {
  const budget = head.quizBudget;
  if((snapshots.has(g) || head.sectionQuiz.workVersion!==undefined) && !snapshots.get(g)?.(head))throw hold();
  if (!g.ready || g.pending.length || g.held.length || !unique(g.passed.map(p => p.slot)) || !unique(g.passed.map(p => p.decision)) ||
      (g.linked?!complete(head,g.bound,g.passed,g.removed,g.drafts,g.required):g.passed.length !== budget.total) || budget.total < Math.max(1,budget.minimum) || budget.total > 300) throw hold();
  const maps: SignedMap[] = budget.ranges.map((range,chunkIndex) => {
    const rows = g.passed.filter(p => p.home.range === chunkIndex);
    if (!g.linked && rows.length !== budget.limits[chunkIndex]) throw hold();
    const chapter=budget.sections[range.sectionIndex].id;
    const chapterGoals=g.goals.get(chapter)||[];
    const dropped=g.removed.filter(r=>r.range===chunkIndex);
    const map: MapRecord = { schema:3,subject:head.subject,kind:"quiz",documentId:head.documentId,sourceMd5:head.sourceMd5,
      operationId:head.id,chunkIndex,chunkCount:budget.ranges.length,pageCount:budget.pageCount,startPage:range.startPage,
      endPage:range.endPage,textHash:range.sourceHash,emptyPages:range.emptyPages,requestedCount:rows.length,
      section:budget.sections[range.sectionIndex],modelsUsed:[head.sectionQuiz.model],segmentStatus:"complete",
      ...(g.linked?{assessmentWorkVersion:head.sectionQuiz.workVersion??linkedWork,planningLimitations:dropped.map(e=>"duplicate "+e.slot+" -> "+e.keeper)}:{}),
      questions:rows.map(r=>r.question),academic:{ clinicalTarget:budget.academic!.clinicalTargets[chunkIndex],
        drafted:rows.length+dropped.length,withheld:dropped.length,
        ...(g.linked?{chapterGoals,priorityCoverage:rows.flatMap(r=>chapterGoals.filter(goal=>
          r.credits.some(x=>x.key===goalKey(chapter,goal))).map(goal=>({goal,slot:r.slot})))}:{}),unresolved:[],notes:rows.flatMap(r=>r.note?[r.note]:[]) } };
    const clean = JSON.parse(JSON.stringify(map));
    return { map:clean,signature:signMap(clean) };
  });
  const questions = g.passed.map(p => p.question);
  const review = assessmentReview(maps.map(m => m.map),questions,budget);
  if (review.unresolved.length) throw hold();
  const links = g.passed.map(({ slot,role,objective,decision }) => ({ slot,role,objective,decision }));
  const manifest = hash([head.id,head.sectionQuiz,maps,links,g.passed.map(p=>isDecisionWork(head.sectionQuiz.workVersion)?
    hash([p.proof,g.removed.filter(e=>e.keeper===p.slot).map(e=>e.proof)]):p.proof)]);
  if (g.publishedManifest && g.publishedManifest!==manifest) throw hold();
  return { maps,questions,review,links,manifest };
}

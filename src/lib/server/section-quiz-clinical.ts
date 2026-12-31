import { createHash } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import type { ProfessionalNote } from "../shared/types";
import type { ClinicalEnrollment } from "../shared/section-quiz";
import { MAX_LEARNING_RECORD_BYTES } from "../shared/limits";
import { MAX_BOOK_SLOTS } from "../shared/quiz-budget";
import { validIntent } from "../shared/quiz-attempt";
import { digestOf } from "./chapter-knowledge";
import { AppError } from "./errors";

type Scope = { subject:string; documentId:string; sourceMd5:string; revision:string; operationId:string; inventory:string };
type Anchor = { span:string; page:number; quote:string };
type ClinicalRole = "Q04" | "Q05";
type ReviewedDecision = {range:number; ordinal:number; intent:string; premise:string; action:string; spans:string[]};
export type ClinicalSeat = {range:number; ordinal:number; hasReviewedDecision:boolean};
type AppraisalRow = {
  role:ClinicalRole; chapter:string; decision:string; anchors:Anchor[]; reviewedDecision?:ReviewedDecision;
  population:string; condition:string; certainty:string;
  note:Omit<ProfessionalNote,"id" | "applicability">;
};
type Appraisal = {
  schema:"section-clinical-appraisal-v1"; scope:Scope; budgetNonce?:string;
  reviewer:string; authority:string; author:string; reviewedAt:string; validUntil:string;
  rights:{ref:string; sourceRevision:string; provider:"nvidia"; reuse:true};
  rows:AppraisalRow[];
};
export type AdmittedClinicalNote = {
  role:ClinicalRole; chapter:string; decision:string; anchors:Anchor[]; note:ProfessionalNote; reviewedDecision?:ReviewedDecision;
};
type Witness = { id:string; page:number; text:string };
const duration = 3 * 3600_000;
const held = () => new AppError(409,"Chưa xác nhận hồ sơ thẩm định nguồn cho lượt này.","CLINICAL_APPRAISAL_HELD");
const text = (x:unknown,max=1000):x is string => typeof x==="string" && x.trim().length>0 && x.length<=max;
const hash = (x:unknown):x is string => typeof x==="string" && /^[a-f0-9]{64}$/u.test(x);
const pin = (s:Scope) => [s.subject,s.documentId,s.sourceMd5,s.revision,s.operationId,s.inventory];

const normalized = (x:string) => x.normalize("NFC").trim().toLowerCase().replace(/\s+/gu," ");

export function clinicalDecisionDigest(chapter:string,role:ClinicalRole,decision:Pick<ReviewedDecision,"intent"|"premise"|"action"|"spans">) {
  const objective=digestOf([chapter,normalized(decision.intent)]);
  return digestOf([objective,role,normalized(decision.premise),normalized(decision.action),decision.spans.slice().sort()]);
}

function validReviewedDecision(row:AppraisalRow) {
  const choice=row.reviewedDecision;
  if (choice===undefined) return true;
  return choice && Number.isSafeInteger(choice.range) && choice.range>=0 &&
    Number.isSafeInteger(choice.ordinal) && choice.ordinal>=0 && choice.ordinal<MAX_BOOK_SLOTS &&
    [choice.intent,choice.premise,choice.action].every(x=>text(x,900) && x.trim().length>=2) &&
    Array.isArray(choice.spans) && choice.spans.length>0 && choice.spans.length<=8 &&
    new Set(choice.spans).size===choice.spans.length &&
    choice.spans.every(id=>hash(id) && row.anchors.some(anchor=>anchor.span===id)) &&
    clinicalDecisionDigest(row.chapter,row.role,choice)===row.decision;
}

function validateRow(row:AppraisalRow, reviewedAt:string) {
  const n = row?.note;
  return row && (row.role==="Q04" || row.role==="Q05") && text(row.chapter,160) && hash(row.decision) &&
    [row.population,row.condition,row.certainty].every(value=>text(value,350)) &&
    Array.isArray(row.anchors) && row.anchors.length >= (row.role==="Q05"?2:1) && row.anchors.length<=8 &&
    new Set(row.anchors.map(x=>x?.span)).size===row.anchors.length &&
    row.anchors.every(x=>x && text(x.span,160) && Number.isSafeInteger(x.page) && x.page>0 && text(x.quote,4000) && x.quote.length>=12) &&
    validReviewedDecision(row) && n && [n.title,n.year,n.license,n.relationship,n.pdfQuote,n.support,n.limitation].every(value=>text(value,4000)) &&
    typeof n.url==="string" && /^https:\/\/[^/\s]+(?:\/[^\s]*)?$/u.test(n.url) && n.url.length<=1200 &&
    (n.agreement==="extends" || n.agreement==="agrees") && n.reviewedAt===reviewedAt &&
    n.pdfQuote.length>=12 && Number.isSafeInteger(n.startPage) && Number.isSafeInteger(n.endPage) &&
    n.startPage>0 && n.endPage>=n.startPage &&
    row.anchors.some(x=>x.page>=n.startPage && x.page<=n.endPage && x.quote===n.pdfQuote);
}

async function readAppraisal(digest:string) {
  // The configured directory is controlled by the local operator. There is no browser input or upload here.
  const root = process.env.MARGIN_SECTION_CLINICAL_DIRECTORY;
  if (!hash(digest) || !root || !isAbsolute(root) || /^[/\\]{2}/u.test(root)) throw held();
  try {
    const file = join(root,digest+".json");
    const stat = await lstat(file);
    if (!stat.isFile() || stat.size<1 || stat.size>MAX_LEARNING_RECORD_BYTES) throw held();
    const bytes = await readFile(file);
    if (bytes.length!==stat.size || createHash("sha256").update(bytes).digest("hex")!==digest) throw held();
    const value = JSON.parse(bytes.toString("utf8")) as Appraisal;
    if (value?.schema!=="section-clinical-appraisal-v1" || !value.scope ||
        !pin(value.scope).every(x=>text(x,300)) || !/^[a-f0-9]{32}$/u.test(value.scope.sourceMd5) || !hash(value.scope.inventory) ||
        value.budgetNonce!==undefined && !validIntent(value.budgetNonce) ||
        !text(value.reviewer,160) || !text(value.author,160) || value.reviewer===value.author || !hash(value.authority) ||
        !text(value.reviewedAt,40) || !text(value.validUntil,40) ||
        !hash(value.rights?.ref) || !text(value.rights.sourceRevision,300) || value.rights.provider!=="nvidia" || value.rights.reuse!==true ||
        !Array.isArray(value.rows) || value.rows.length<1 || value.rows.length>MAX_BOOK_SLOTS ||
        !value.rows.every(row=>validateRow(row,value.reviewedAt))) throw held();
    const keys = value.rows.map(row=>digestOf([row.role,row.chapter,row.decision]));
    const seats=value.rows.flatMap(row=>row.reviewedDecision ? [digestOf([row.reviewedDecision.range,row.reviewedDecision.ordinal])] : []);
    if (keys.length!==new Set(keys).size || seats.length!==new Set(seats).size) throw held();
    return value;
  } catch {
    throw held();
  }
}

function coversWindow(value:Appraisal, at:number) {
  const reviewed = Date.parse(value.reviewedAt), until = Date.parse(value.validUntil);
  return Number.isFinite(at) && Number.isFinite(reviewed) && Number.isFinite(until) &&
    reviewed<=at && at-reviewed<=90*86400_000 && at+duration<=until;
}

type Source = Pick<Scope,"subject"|"documentId"|"sourceMd5"|"revision">;

async function activeAppraisal(source:Source,now:number) {
  const digest = process.env.MARGIN_SECTION_CLINICAL_ACTIVE;
  if (!digest) return undefined;
  const record = await readAppraisal(digest);
  if (record.scope.subject!==source.subject || record.scope.documentId!==source.documentId) return undefined;
  if (record.scope.sourceMd5!==source.sourceMd5 || record.scope.revision!==source.revision ||
      !validIntent(record.budgetNonce) || !coversWindow(record,now) ||
      record.reviewer!==process.env.MARGIN_SECTION_CLINICAL_REVIEWER ||
      record.authority!==process.env.MARGIN_SECTION_CLINICAL_REVIEWER_AUTHORITY) throw held();
  return {digest,scope:record.scope,nonce:record.budgetNonce};
}

export async function readClinicalEnrollment(source:Source,now=Date.now()):Promise<ClinicalEnrollment | undefined> {
  const active = await activeAppraisal(source,now);
  if (active) return {nonce:active.nonce,operationId:active.scope.operationId,inventory:active.scope.inventory,appraisal:active.digest};
}

export async function selectClinicalAppraisal(scope:Scope,nonce:string,now=Date.now()) {
  const active = await activeAppraisal(scope,now);
  if (!active) return undefined;
  if (active.nonce!==nonce || digestOf(pin(active.scope))!==digestOf(pin(scope))) throw held();
  return active.digest;
}

export async function loadClinicalAppraisal(digest:string, scope:Scope, startedAt:string):Promise<AdmittedClinicalNote[]> {
  const record=await readAppraisal(digest);
  // Older signed heads keep their exact original appraisal even when the active selection later changes.
  if (digestOf(pin(record.scope))!==digestOf(pin(scope)) || !coversWindow(record,Date.parse(startedAt))) throw held();
  return record.rows.map((row,index)=>{
    const { title,year,url,license,reviewedAt,relationship,pdfQuote,support,limitation,agreement,startPage,endPage }=row.note;
    const note:ProfessionalNote = { id:digestOf([digest,index]),title,year,url,license,reviewedAt,relationship,pdfQuote,support,limitation,
      agreement,startPage,endPage,applicability:[row.population,row.condition,row.certainty].join(" · ") };
    return {role:row.role,chapter:row.chapter,decision:row.decision,anchors:row.anchors,note,
      ...(row.reviewedDecision ? {reviewedDecision:row.reviewedDecision} : {})};
  });
}

const anchored = (a:Anchor,witness:Witness[]) => witness.some(s => s.id===a.span && s.page===a.page &&
  s.text.includes(a.quote) && s.text.indexOf(a.quote)===s.text.lastIndexOf(a.quote));

export function reviewedDecisionForSeat(allowed:AdmittedClinicalNote[],role:ClinicalRole,chapter:string,range:number,ordinal:number,own:Witness[]) {
  const note=allowed.find(item=>item.role===role && item.chapter===chapter && item.reviewedDecision?.range===range &&
    item.reviewedDecision.ordinal===ordinal);
  const choice=note?.reviewedDecision;
  if (!choice || !note || !choice.spans.every(id=>note.anchors.some(anchor=>anchor.span===id && anchored(anchor,own)))) return undefined;
  return {intent:choice.intent,premise:choice.premise,action:choice.action,role,spans:choice.spans,selfContained:false};
}

export function clinicalNotesForDecision(
  allowed:AdmittedClinicalNote[], role:ClinicalRole, chapter:string, decision:string, witness:Witness[],
  local:string[], peer:string[],seat?:ClinicalSeat,
) {
  return allowed.filter(row=>{
    if (row.role!==role || row.chapter!==chapter || row.decision!==decision || !row.anchors.every(anchor=>anchored(anchor,witness))) return false;
    if (row.reviewedDecision && (!seat?.hasReviewedDecision || row.reviewedDecision.range!==seat.range ||
        row.reviewedDecision.ordinal!==seat.ordinal)) return false;
    const localAnchors = row.anchors.filter(a=>local.includes(a.span) && !peer.includes(a.span));
    if (role==="Q04") return localAnchors.length>0;
    return row.anchors.some(a=>peer.includes(a.span) && !local.includes(a.span) &&
      localAnchors.some(b=>b.quote.normalize("NFC").trim()!==a.quote.normalize("NFC").trim()));
  }).map(row=>row.note);
}

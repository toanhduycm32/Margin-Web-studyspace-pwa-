import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import type { Lesson } from "./autonomous-study-design";
import type { Operation } from "./autonomous-study-store";
import { AppError } from "./errors";
import { mechanicalStudyDelivery } from "./nemotron-study-profile";

type Hold = {id:string;digest:string;reason:string};

export function matchingStudyHolds(op:Pick<Operation,"id"|"bank"|"source">,document:unknown):Hold[] {
  if(op.source.delivery===mechanicalStudyDelivery||!op.source.workflow||!op.bank||!document||typeof document!=="object")return [];
  const proposed=document as {operation?:unknown;holds?:unknown};
  if(proposed.operation!==op.id||!Array.isArray(proposed.holds))return [];
  const byId=new Map(op.bank.map(q=>[q.id,q]));
  const held=new Map<string,Hold>();
  for(const raw of proposed.holds){
    if(!raw||typeof raw!=="object")continue;
    const item=raw as Partial<Hold>;
    if(typeof item.id!=="string"||typeof item.digest!=="string"||typeof item.reason!=="string"||
      !item.reason.trim()||item.reason.length>400)continue;
    const q=byId.get(item.id);
    if(q&&createHash("sha256").update(JSON.stringify(q)).digest("hex")===item.digest)
      held.set(q.id,{id:item.id,digest:item.digest,reason:item.reason});
  }
  return [...held.values()];
}

export function studyReviewHolds(op:Operation) {
  return matchingStudyHolds(op,readStudyReview(op));
}

export function matchingSummaryHolds(op:string,lessons:Lesson[],document:unknown) {
  if(!document||typeof document!=="object")return [];
  const proposed=document as {operation?:unknown;summaryHolds?:unknown};
  if(proposed.operation!==op||!Array.isArray(proposed.summaryHolds))return [];
  const digests=new Set(lessons.map(lesson=>createHash("sha256").update(JSON.stringify(lesson)).digest("hex")));
  return proposed.summaryHolds.flatMap(raw=>{
    if(!raw||typeof raw!=="object")return [];
    const item=raw as Partial<Hold>;
    return typeof item.digest==="string"&&digests.has(item.digest)&&typeof item.reason==="string"&&
      !!item.reason.trim()&&item.reason.length<=400?[{digest:item.digest,reason:item.reason}]:[];
  });
}

export function readStudyReview(op:Operation):unknown {
  const path=process.env.MARGIN_STUDY_REVIEW_FILE;
  if(op.source.delivery===mechanicalStudyDelivery||!path||!op.source.workflow)return null;
  if(!isAbsolute(path))throw new AppError(503,"Hồ sơ rà soát học liệu cần đường dẫn local.");
  try{
    const data=readFileSync(path,"utf8");
    if(Buffer.byteLength(data,"utf8")>200_000)throw Error("review-size");
    return JSON.parse(data);
  }catch{
    throw new AppError(503,"Không mở được hồ sơ rà soát học liệu local.");
  }
}

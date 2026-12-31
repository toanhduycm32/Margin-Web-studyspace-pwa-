import type { ArtifactRecord, QuizQuestion, AttemptRecord, SignedMap } from "../shared/types";
import { quizReadChanged, quizReadChangedMessage, type Practice, type PracticeQuestion, type SegmentRef } from "../shared/quiz-view";
import { questionGroups } from "../shared/learning-navigation";
import { normalizedAnswers, responseType, scoreQuiz } from "../shared/quiz";
import { signMap, verifyMap, seal, unseal } from "./crypto";
import { AppError } from "./errors";
import { getMap, listAttempts, lookupAttempt, sectionOperation, publishedGeneration, savedSectionHistory, sectionReadPin } from "./store";
import type { Owner } from "./section-quiz-store";

const invalid = () => new AppError(409,"Chưa xác nhận đúng phiên bản. Hãy mở lại học liệu.");
type ReaderOwner = Owner & { connectedAt?: string };

export async function confirmQuizRead(owner:ReaderOwner, bank:ArtifactRecord, expected?:string | null, live=false) {
  const publication = await confirmedQuizPublication(owner,bank);
  if (publication ? expected!==publication.readContext || live && publication.historyOnly : expected!=null) {
    throw new AppError(409,quizReadChangedMessage,quizReadChanged);
  }
  return publication;
}
export function practice(bank:ArtifactRecord, owner:string, revision?:string, allocation?:Practice["allocation"]):Practice {
  const {id,documentId,sourceMd5,createdAt,completion,resumable,readablePages,pageCount,coveredThroughPage,generation} = bank;
  const {questions} = bank.payload as {questions:QuizQuestion[]};
  const groups = questionGroups(questions,bank.sections).map(({indices,startPage},i)=>({
    id:String(i),title:"Bài "+(i+1),indices,startPage
  }));
  const body = { kind:"quiz" as const,view:"practice-v1" as const,id,documentId,sourceMd5,createdAt,completion,
    resumable,readablePages,pageCount,coveredThroughPage,revision,section:!!bank.sectionProof,
    ...(allocation?{allocation}:{}),
    emptyPages:bank.emptyPages.filter(Number.isInteger), groups,
    ...(generation ? {generation:{operationId:generation.operationId,startedAt:generation.startedAt}} : {}),
    payload:{questions:questions.map((q,i):PracticeQuestion=>{
      const type=responseType(q);
      const n="selectionCount" in q ? q.selectionCount : null;
      if(type==="select_n" && (!n || !Number.isInteger(n) || n<1 || n>=q.options.length)) throw invalid();
      return {id:signMap(["item",owner,id,i]),question:q.question,options:q.options.slice(),
        startPage:q.startPage,endPage:q.endPage,responseType:type,
        shuffle:!("shuffleOptions" in q && q.shuffleOptions===false) &&
          !q.options.some(o=>/(?<![\p{L}\p{M}\p{N}_])[A-F](?:\s+(?:và|and|hoặc|or)\s+|\s*&\s*)[A-F](?![\p{L}\p{M}\p{N}_])/iu.test(o.normalize("NFC"))),
        ...("clinicalCase" in q && q.clinicalCase ? {clinicalCase:q.clinicalCase} : {}),
        ...(type==="select_n" && n ? {selectionCount:n} : {})};
    })} };
  return {...body,stamp:signMap(["practice-v1",owner,signMap(bank),body])};
}
export async function artifactRead(owner:ReaderOwner,bank:ArtifactRecord) {
  if (bank.kind === "summary") return {artifact:bank};
  if (bank.kind !== "quiz") throw invalid();
  const publication = await confirmedQuizPublication(owner,bank);
  return {
    artifact: practice(bank,owner.sub,publication?.revision,publication?.allocation),
    ...(publication ? {readContext:publication.readContext,historyOnly:publication.historyOnly} : {}),
  };
}

export async function artifactView(owner:ReaderOwner,bank:ArtifactRecord) {
  if(bank.sectionProof) {
    const {takeVerifiedBank}=await import("./section-quiz-controller");
    const verified=takeVerifiedBank(bank,owner);
    if(verified)return practice(bank,owner.sub,verified.revision,verified.allocation);
  }
  const result=await artifactRead(owner,bank);
  if ("historyOnly" in result && result.historyOnly) throw invalid();
  return result.artifact;
}

export async function confirmedQuizPublication(owner:ReaderOwner,bank:ArtifactRecord) {
  if (!bank.sectionProof) return undefined;
  const operationId=bank.generation?.operationId;
  const {sub,connectedAt}=owner;
  if(!operationId || !sub || !connectedAt) throw invalid();
  const op=await sectionOperation(sub,owner.accessToken,{id:operationId,kind:"quiz",documentId:bank.documentId,sourceMd5:bank.sourceMd5});
  if(!op.sectionQuiz || op.sectionQuiz.scope!==bank.sectionProof.scope) throw invalid();
  const {authorize,ledger,anchor,observeLegacySectionSource,reopenSeal}=await import("./section-quiz-store");
  const observed=op.sectionQuiz.version==="section-v1" ? await observeLegacySectionSource(owner,op) : null;
  const historyOnly=!!observed && observed.version!==op.sectionQuiz.revision;
  if(observed && !historyOnly && observed.sourceMd5!==op.sourceMd5) throw invalid();
  const head=historyOnly && observed ? observed.head : await authorize(owner,op);
  const binding=await sectionReadPin(sub,owner.accessToken,head,bank);
  const source=binding.evidence[0];
  if(source.revision!==(observed?.version??head.sectionQuiz.revision) ||
      source.md5!==(observed?.sourceMd5??head.sourceMd5)) throw invalid();
  const chain=await ledger(owner,anchor(head),true);
  const {checkedSeal,sealIdentity,sealedVersion}=await import("./section-quiz-controller");
  const pin=sealIdentity(head,chain);
  const row=chain.rows.find(r=>r.operation===head.id && r.event.kind==="seal");
  if(!pin || !row || row.event.kind!=="seal" || pin.manifest!==bank.sectionProof.manifest) throw invalid();
  let allocation:Practice["allocation"];
  if(sealedVersion(head,row.event.maps)==="linked"){
    const checked=await checkedSeal(owner,{operationId,documentId:bank.documentId,sourceMd5:bank.sourceMd5,
      kind:"quiz",mode:head.sectionQuiz.version,action:"status"},pin);
    if(!checked.linked || !isDeepStrictEqual(checked.existing,bank)) throw invalid();
    allocation={planned:head.quizBudget.total,published:checked.count};
  } else {
    const stored=historyOnly ? await savedSectionHistory(owner.accessToken,head) : await publishedGeneration(owner.accessToken,head);
    if(!isDeepStrictEqual(stored,bank)) throw invalid();
    await reopenSeal(owner,head,chain,row.sequence);
    if(!isDeepStrictEqual(sealIdentity(head,await ledger(owner,anchor(head),true)),pin)) throw invalid();
  }
  const reopened=await sectionReadPin(sub,owner.accessToken,head,bank);
  if(!isDeepStrictEqual(binding,reopened) || owner.sub!==sub || owner.connectedAt!==connectedAt)
    throw new AppError(409,quizReadChangedMessage,quizReadChanged);
  const readContext=signMap(["quiz-read-v2",sub,connectedAt,binding,signMap(head),signMap(bank),pin,historyOnly]);
  return {revision:head.sectionQuiz.revision,readContext,historyOnly,allocation};
}
export function checkAttempt(owner:string,bank:ArtifactRecord,a:AttemptRecord) {
  const {questions}=bank.payload as {questions:QuizQuestion[]};
  if(a.artifactId!==bank.id || a.documentId!==bank.documentId ||
      a.questionCount!==questions.length || ![1,2].includes(a.schema) || bank.sectionProof && a.schema!==2)throw invalid();
  if(a.schema===2){
    const {binding,...payload}=a;
    if(!a.intent || !binding || !verifyMap([owner,payload],binding))throw invalid();
  }
  try {
    const answers=normalizedAnswers(questions,a.answers);
    if(scoreQuiz(questions,answers)!==a.score) throw invalid();
    return answers;
  } catch { throw invalid(); }
}
export function receipt(a:AttemptRecord) {
  const {schema,id,artifactId,documentId,createdAt,answers,score,questionCount,intent}=a;
  return {schema,id,artifactId,documentId,createdAt,answers,score,questionCount,intent};
}
export async function review(owner:ReaderOwner,bank:ArtifactRecord,attemptId:string,expected?:string | null) {
  const publication = await confirmQuizRead(owner,bank,expected);
  const view = practice(bank,owner.sub,publication?.revision,publication?.allocation);
  const a=(await listAttempts(owner.accessToken,bank.id)).find(saved=>saved.id===attemptId);
  if(!a)throw new AppError(404,"Không tìm thấy lần nộp.");
  const {questions}=bank.payload as {questions:QuizQuestion[]};
  if (a.schema===2 && a.intent) {
    const stored=await lookupAttempt(owner.accessToken,owner.sub,bank.id,a.intent);
    if(!stored || signMap(stored)!==signMap(a)) throw invalid();
  } else if(a.schema===2) throw invalid();
  if (publication) await confirmQuizRead(owner,bank,expected);
  const answers=checkAttempt(owner.sub,bank,a);
  const readContext = publication?.readContext;
  if (readContext) await confirmQuizRead(owner,bank,readContext);
  return {attempt:receipt({...a,answers}),stamp:view.stamp,questions,...(publication ? {readContext,historyOnly:publication.historyOnly} : {})};
}

export function segmentRef(name:string, signed:SignedMap):SegmentRef {
  const {map,signature}=signed;
  if(!verifyMap(map,signature) || map.kind!=="quiz") throw invalid();
  return {version:"segment-v1",index:map.chunkIndex,ref:seal({purpose:"segment-v1",name,binding:signMap([name,map,signature])})};
}
export function checkPrefix(indices:number[],limits:number[]|undefined,count:number,partial:boolean) {
  const work=limits ? limits.flatMap((n,i)=>n>0?[i]:[]) : Array.from({length:count},(_,i)=>i);
  if(!indices.length || !Number.isSafeInteger(count) || count<1 ||
    (partial ? indices.length>=work.length : indices.length!==work.length) ||
    indices.some((k,i)=>!Number.isInteger(k)||k!==work[i])) throw invalid();
}
export async function reopenSegments(owner:Owner,refs:unknown[],scope:{operationId:string;documentId:string;sourceMd5:string;partial?:boolean},limits?:number[]) {
  if(!Array.isArray(refs) || !refs.length || refs.length>(limits?.length??160))throw invalid();
  if(limits)checkPrefix(refs.map(r=>(r as SegmentRef)?.index),limits,limits.length,!!scope.partial);
  const result:SignedMap[]=[];
  for(const raw of refs) {
    const r=raw as SegmentRef;
    if(!r || Object.keys(r).sort().join()!=="index,ref,version" || r.version!=="segment-v1" ||
      typeof r.ref!=="string" || r.ref.length>3000) throw invalid();
    let token:{name:string;purpose:string;binding:string};
    try { token=unseal(r.ref); } catch { throw invalid(); }
    if(!token || Object.keys(token).sort().join()!=="binding,name,purpose" || token.purpose!=="segment-v1" ||
      typeof token.name!=="string" || !token.name.startsWith("map-v3-quiz-")) throw invalid();
    const saved=await getMap(owner.accessToken,token.name);
    if(!saved || !verifyMap(saved.map,saved.signature) || token.binding!==signMap([token.name,saved.map,saved.signature])) throw invalid();
    const m=saved.map;
    if(m.kind!=="quiz"||m.chunkIndex!==r.index||m.subject!==owner.sub||m.operationId!==scope.operationId||
      m.documentId!==scope.documentId||m.sourceMd5!==scope.sourceMd5||m.schema!==3||m.chunkCount>10000) throw invalid();
    result.push(saved);
  }
  checkPrefix(result.map(s=>s.map.chunkIndex),limits,result[0]?.map.chunkCount,!!scope.partial);
  return result;
}
import { isDeepStrictEqual } from "node:util";

import {AppError} from "./errors";
import {validIntent} from "../shared/quiz-attempt";
import type {Catalog} from "./catalog-v7-source";
import {select7,writable7,begin7,extend7,get7,plan7,ready7,revoke7,stop7,transaction7,v7Protocol,verify7,type DB,type Op} from "./catalog-v7-store";
import {grade7,resume7,view7} from "./catalog-v7-lifecycle";

export type StudyCommand={
  action:string;preview?:string;op?:string;nonce?:string;question?:string;attempt?:string;choices?:unknown;bank?:string;limit?:number
};
export type Envelope={owner:string;connectedAt:string;doc:string;revision:string;md5:string;
  kind:Op["kind"];journal:boolean;command:StudyCommand;catalog?:Catalog;started?:number};

const unavailable=()=>new AppError(404,"Không tìm thấy lượt học cho tài khoản và phiên bản PDF này.");
// An explicitly selected historical bank still supports practice and cancellation.
// Only commands that can generate more material need an og1 writer.
export function mutateStudy7(db:DB,scope:Pick<Envelope,"owner"|"connectedAt"|"doc"|"md5"|"revision"|"kind">,b:StudyCommand){
  const {owner,connectedAt,doc,md5,revision,kind}=scope;
  verify7(db,owner,connectedAt);
  if(!b.op)throw unavailable();
  const op=get7(db,b.op);
  if(op.owner!==owner||op.doc!==doc||op.md5!==md5||op.revision!==revision||op.kind!==kind)throw unavailable();
  if(b.action==="answer"||b.action==="stop"){
    const plan=plan7(db,op.id,op.plan);
    if(plan.source!==op.source||(plan.target?"quiz":"summary")!==kind)throw unavailable();
    if(b.action==="stop")return stop7(db,op);
    if(!b.question||!b.attempt||!validIntent(b.attempt)||!b.bank)throw unavailable();
    return grade7(db,op,b.question,b.attempt,b.choices,b.bank);
  }
  writable7(db,op,kind);
  if(b.action==="continue")resume7(db,op);
  else if(b.action==="extend")extend7(db,op);
  else throw unavailable();
}

export function dispatchStudy(input:Envelope){
  const {owner,connectedAt,doc,revision,md5,kind,journal,command:b,catalog}=input;
  if(!owner)throw unavailable();
  if(b.action==="disconnect"){revoke7(owner);return {disconnected:true}}
  if(!doc||!revision||!md5||(kind!=="quiz"&&kind!=="summary"))throw unavailable();
  transaction7(db=>verify7(db,owner,connectedAt));
  let selected=b.op;
  if(b.action==="begin"){
    const i=catalog?.identity;
    if(!catalog||!i||i.owner!==owner||i.doc!==doc||i.md5!==md5||i.revision!==revision||
       i.connectedAt!==connectedAt||!b.nonce||!validIntent(b.nonce)||!ready7())throw unavailable();
    selected=begin7(catalog,kind,b.nonce,input.started??Date.now(),b.limit,b.preview);
  }else if(b.action!=="read"){
    const reply=transaction7(db=>mutateStudy7(db,input,b));
    if(reply)return reply;
  }
  return transaction7(db=>{
    verify7(db,owner,connectedAt);
    const {op,versions}=select7(db,owner,doc,md5,revision,kind,selected);
    if(!op)return {state:"new",kind,protocol:v7Protocol,versions};
    return {...view7(db,op,journal),versions};
  });
}

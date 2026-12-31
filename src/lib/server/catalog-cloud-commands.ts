import {AppError} from "./errors";
import {validIntent} from "../shared/quiz-attempt";
import type {Catalog} from "./catalog-v7-source";
import {begin7,extend7,get7,ready7,revoke7,stop7,transaction7,v7Protocol,verify7,type Op} from "./catalog-v7-store";
import {grade7,resume7,view7} from "./catalog-v7-lifecycle";

export type StudyCommand={
  action:string;op?:string;nonce?:string;question?:string;attempt?:string;choices?:unknown;bank?:string;limit?:number
};
export type Envelope={owner:string;connectedAt:string;doc:string;revision:string;md5:string;
  kind:Op["kind"];journal:boolean;command:StudyCommand;catalog?:Catalog;started?:number};

const unavailable=()=>new AppError(404,"Không tìm thấy lượt học cho tài khoản và phiên bản PDF này.");
export function dispatchStudy(input:Envelope){
  const {owner,connectedAt,doc,revision,md5,kind,journal,command:b,catalog}=input;
  if(!owner)throw unavailable();
  if(b.action==="disconnect"){revoke7(owner);return {disconnected:true}}
  if(!doc||!revision||!md5)throw unavailable();
  transaction7(db=>verify7(db,owner,connectedAt));
  let selected=b.op;
  if(b.action==="begin"){
    const i=catalog?.identity;
    if(!catalog||!i||i.owner!==owner||i.doc!==doc||i.md5!==md5||i.revision!==revision||
       i.connectedAt!==connectedAt||!b.nonce||!validIntent(b.nonce)||!ready7())throw unavailable();
    selected=begin7(catalog,kind,b.nonce,input.started??Date.now(),b.limit);
  }else if(b.action!=="read"){
    if(!b.op)throw unavailable();
    const reply=transaction7(db=>{
      verify7(db,owner,connectedAt);
      const op=get7(db,b.op!);
      if(op.owner!==owner||op.doc!==doc||op.md5!==md5||op.revision!==revision)throw unavailable();
      if(b.action==="answer"&&b.question&&b.attempt&&validIntent(b.attempt)&&b.bank)
        return grade7(db,op,b.question,b.attempt,b.choices,b.bank);
      if(b.action==="stop")stop7(db,op);
      else if(b.action==="continue")resume7(db,op);
      else if(b.action==="extend")extend7(db,op);
      else throw unavailable();
    });
    if(reply)return reply;
  }
  return transaction7(db=>{
    verify7(db,owner,connectedAt);
    const op=db.prepare("SELECT * FROM study_v7_op WHERE owner=? AND doc=? AND md5=? AND revision=? AND (? IS NULL OR id=?) ORDER BY created DESC LIMIT 1")
      .get(owner,doc,md5,revision,selected??null,selected??null) as Op|undefined;
    if(selected&&!op)throw unavailable();
    if(!op)return {state:"new",protocol:v7Protocol};
    const versions=db.prepare("SELECT id,created,kind FROM study_v7_op WHERE owner=? AND doc=? AND md5=? AND revision=? ORDER BY created DESC")
      .all(owner,doc,md5,revision);
    return {...view7(db,op,journal),versions};
  });
}

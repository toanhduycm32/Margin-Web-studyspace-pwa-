export type Watch={id:string;doc:string;bank:string;protocol:string;last:number;expires:number};
export type Progress={
  id?:string;kind?:string;protocol?:string;bankRevision?:string;state:string;finished?:number|null;
  canContinue?:boolean;providerIdentityHold?:boolean;
  delivery?:{assigned:number;visibleAssigned:number;gradable:number;visible:number};
};
export function outcome(w:Watch,s:Progress){
  if(s.id!==w.id||s.protocol!==w.protocol||s.kind!=="quiz"||s.bankRevision!==w.bank)return "ignore";
  if(s.state==="stopped")return "stop";
  if(!s.finished||s.canContinue||s.providerIdentityHold||!["ready","partial","held"].includes(s.state))return "wait";
  const d=s.delivery;
  return s.state==="ready"&&d&&d.assigned>0&&d.visibleAssigned===d.assigned&&d.gradable===d.visible?"ready":"partial";
}
export const watchPrefix="margin:quiz-ready:";
export async function accountKey(connection:string){
  const hash=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(connection));
  return watchPrefix+Array.from(new Uint8Array(hash),n=>n.toString(16).padStart(2,"0")).join("")+":";
}
export function watchUrl(w:Watch){
  return "/study?"+new URLSearchParams({id:w.doc,kind:"quiz",protocol:w.protocol,op:w.id});
}

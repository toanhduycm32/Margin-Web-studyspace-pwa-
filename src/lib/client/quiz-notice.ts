export type Watch={id:string;doc:string;bank:string;protocol:string;last:number;expires:number;
  generation?:string;sequence?:number;dispatching?:boolean};
export type Progress={
  id?:string;kind?:string;protocol?:string;bankRevision?:string;state:string;finished?:number|null;
  canContinue?:boolean;providerIdentityHold?:boolean;sequence?:number;
  delivery?:{assigned:number;visibleAssigned:number;gradable:number;visible:number;gradableAssigned?:number;
    extra?:number;fenced?:number};
};
export function completion(s:Progress){
  if(s.state==="stopped")return "stop";
  if(!s.finished||s.canContinue||s.providerIdentityHold)return "wait";
  if(s.state==="held"||s.state==="partial")return s.state as "held"|"partial";
  if(s.state!=="ready")return "wait";
  const d=s.delivery;
  if(!d||d.assigned<=0||d.visibleAssigned!==d.assigned)return "partial";
  if(d.gradableAssigned!==undefined)return d.gradableAssigned===d.assigned?"ready":"partial";
  return d.visible===d.assigned&&d.gradable===d.assigned&&!d.extra&&!d.fenced?"ready":"partial";
}
export const titles={
  ready:"Bộ câu hỏi đã sẵn sàng",
  partial:"Lượt tạo hoàn tất một phần. Hãy kiểm tra các vị trí chưa xác nhận.",
  held:"Lượt tạo đang bị giữ. Hãy xem lý do trong trang luyện tập."
};
export function outcome(w:Watch,s:Progress){
  if(s.id!==w.id||s.protocol!==w.protocol||s.kind!=="quiz"||s.bankRevision!==w.bank||
    (s.sequence??0)<(w.sequence??0))return "ignore";
  return completion(s);
}
export const watchPrefix="margin:quiz-ready:";
export async function accountKey(connection:string){
  const hash=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(connection));
  return watchPrefix+Array.from(new Uint8Array(hash),n=>n.toString(16).padStart(2,"0")).join("")+":";
}
export function watchUrl(w:Watch){
  return "/study?"+new URLSearchParams({id:w.doc,kind:"quiz",protocol:w.protocol,op:w.id});
}

export const linkPrefix="margin:quiz-link:";
export const noticeHash="#margin-quiz=";
export const validTime=(w:Watch)=>w.expires>Date.now()&&w.expires<=Date.now()+86400000;
export function boundNotice(hash:string,prefix:string,search:string){
  const token=hash.slice(noticeHash.length);
  if(!hash.startsWith(noticeHash)||!/^[a-f0-9-]{36}$/.test(token))return;
  const item=JSON.parse(localStorage.getItem(linkPrefix+token)??"null") as
    {prefix:string;watch:Watch}|null;
  if(!item||item.prefix!==prefix||!validTime(item.watch)||item.watch.generation!==token)return;
  if(watchUrl(item.watch)!=="/study"+search)return;
  return item.watch;
}

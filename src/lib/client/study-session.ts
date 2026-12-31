import { validIntent } from "../shared/quiz-attempt";
// No source text or tokens: account/document/artifact-scoped practice state only.
export type StudySession = { answers: number[][]; orders: number[][]; group: number; subtopic: string; intent?: string; locked?: boolean };
export function studySessionKey(account: string, document: string, artifact: string): string {
  return `margin-study:${encodeURIComponent(account)}:${encodeURIComponent(document)}:${encodeURIComponent(artifact)}`;
}
export function readStudySession(key: string, optionCounts: number[]): StudySession | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(key) || "null");
    if (!value || (value.intent !== undefined && !validIntent(value.intent)) || (value.locked && !value.intent) || !Array.isArray(value.answers) || !Array.isArray(value.orders) ||
      (value.locked && value.answers.length !== optionCounts.length) || value.answers.length > optionCounts.length || value.orders.length !== optionCounts.length ||
      !Number.isInteger(value.group) || value.group < 0 || typeof value.subtopic !== "string") return null;
    if (value.orders.some((order: unknown, i: number) => !Array.isArray(order) || order.length !== optionCounts[i] ||
      new Set(order).size !== order.length || order.some((n) => !Number.isInteger(n) || n < 0 || n >= optionCounts[i]))) return null;
    if (value.answers.some((answer: unknown, i: number) => answer != null && (!Array.isArray(answer) ||
      new Set(answer).size !== answer.length || answer.some((n) => !Number.isInteger(n) || n < 0 || n >= optionCounts[i])))) return null;
    return { ...value, answers: value.answers.map((a: number[] | null) => a || []) };
  } catch { return null; }
}
export function writeStudySession(key: string, value: StudySession): boolean {
  try { sessionStorage.setItem(key, JSON.stringify(value)); return true; } catch { return false; }
}

// Only the matching write is an acknowledgement. A different writer advances
// the preimage for the next movement, never a retry of the stale position.
type Cursor={page:number;offset:number;version?:number;op?:string;sourceMd5?:string;revision?:string};
export function cursorReceipt(sent:Cursor & {version:number;op:string},seen:Cursor){
  if(!sent.revision||!sent.sourceMd5||seen.revision!==sent.revision||seen.sourceMd5!==sent.sourceMd5||
    !seen.op||!Number.isSafeInteger(seen.version)||(seen.version??-1)<=sent.version||
    !Number.isSafeInteger(seen.page)||seen.page<1||!Number.isFinite(seen.offset)||seen.offset<0||seen.offset>1)
    throw Error("Chưa xác nhận được vị trí đọc.");
  const own=seen.op===sent.op;
  if(own&&(seen.version!==sent.version+1||seen.page!==sent.page||seen.offset!==sent.offset))
    throw Error("Vị trí đã lưu khác lần gửi.");
  return {version:seen.version!,own};
}

export type Practice={choices:string[];attempt?:string;score?:number};
export function practiceKey(owner:string,doc:string,op:string,bank:string){
  return "margin-practice-v1:"+JSON.stringify([owner,doc,op,bank]);
}
export function lastQuestion(key:string){
  try{return localStorage.getItem(key)}catch{return null}
}
export function rememberQuestion(key:string,id:string){
  try{localStorage.setItem(key,id)}catch{/* A missing cursor never invalidates a saved submission. */}
}
export function restorePractice(key:string,question:string,options:string[]):Practice{
  // Never silently substitute a fresh intent for an unreadable pending submission.
  const saved=localStorage.getItem(key+":"+JSON.stringify(question));
  if(saved===null)return {choices:[]};
  const p=JSON.parse(saved);
  if(p&&Array.isArray(p.choices)&&new Set(p.choices).size===p.choices.length&&
    p.choices.every((v:unknown)=>typeof v==="string"&&options.includes(v))&&
    (p.attempt===undefined||validIntent(p.attempt)&&p.choices.length)&&
    (p.score===undefined||p.attempt&&(p.score===0||p.score===1)))
    return {choices:p.choices,attempt:p.attempt,score:p.score};
  throw Error("Bản nháp không khớp câu hỏi.");
}
export function savePractice(key:string,question:string,p:Practice){
  const item=key+":"+JSON.stringify(question);
  const body=JSON.stringify({choices:p.choices,attempt:p.attempt,score:p.score});
  localStorage.setItem(item,body);
  if(localStorage.getItem(item)!==body)throw Error("Chưa lưu được bài làm.");
  rememberQuestion(key,question);
}

// A fresh history entry for the same operation must still open that operation.
// The fragment is a random tab-local handle, never a request ID or PDF content.
const beginPrefix="#margin-begin=";
const missingBegin=()=>Error("Không xác nhận được mã tạo lượt trong phiên này.");
export async function beginScope(connection:string,doc:string,protocol:string,kind:string,opened:string){
  const bytes=new TextEncoder().encode(JSON.stringify([connection,doc,protocol,kind,opened]));
  const hash=await crypto.subtle.digest("SHA-256",bytes);
  return Array.from(new Uint8Array(hash),n=>n.toString(16).padStart(2,"0")).join("");
}
export function pendingBegin(scope:string,hash:string){
  if(!hash.startsWith(beginPrefix))return null;
  const handle=hash.slice(beginPrefix.length);
  if(!validIntent(handle))throw missingBegin();
  const nonce=sessionStorage.getItem("margin-begin:"+scope+":"+handle);
  if(!nonce||!validIntent(nonce))throw missingBegin();
  return nonce;
}
export function rememberBegin(scope:string,nonce:string){
  if(!validIntent(nonce))throw missingBegin();
  const handle=crypto.randomUUID(),hash=beginPrefix+handle;
  sessionStorage.setItem("margin-begin:"+scope+":"+handle,nonce);
  if(pendingBegin(scope,hash)!==nonce)throw missingBegin();
  return hash;
}
export function forgetBegin(scope:string,hash:string){
  if(!hash.startsWith(beginPrefix))return;
  try{sessionStorage.removeItem("margin-begin:"+scope+":"+hash.slice(beginPrefix.length))}
  catch{/* The URL already pins the committed operation. */}
}

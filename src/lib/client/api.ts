export class ApiError extends Error {
  constructor(public status: number, message: string, public code?: string,
    public retryAfterMs?: number) { super(message); }
}

const sessionChanged = () => new ApiError(409, "Phiên Google đã thay đổi. Hãy tải lại trang.", "SESSION_CHANGED");

// Page lifetime only. Never persist this marker or send it outside same-origin app routes.
let tabSession: string | undefined;
let connectionEpoch=0;
let revoked=false;
export const sessionLostEvent="margin:session-lost";
function revokeSession() {
  connectionEpoch++;
  revoked=true;
  tabSession=undefined;
  journal=undefined;
  if(typeof window!=="undefined")window.dispatchEvent(new Event(sessionLostEvent));
}
export async function checkConnection(expected:string) {
  const epoch=connectionEpoch;
  const account=await api<{email:string;connectedAt:string}>("/api/auth/me");
  if(epoch!==connectionEpoch || !expected || expected!==JSON.stringify([account.email,account.connectedAt])) {
    if(epoch===connectionEpoch)revokeSession();
    throw sessionChanged();
  }
}
export const tabHeaders = (): Record<string, string> => tabSession ? { "X-Margin-Session": tabSession } : {};

export async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
  const epoch=connectionEpoch;
  if(revoked && path!=="/api/auth/start" && path!=="/api/auth/me" && path!=="/api/config")throw sessionChanged();
  const marker=tabSession;
  const headers = new Headers(options.headers);
  if (tabSession && path.startsWith("/api/")) headers.set("X-Margin-Session", tabSession);
  if (options.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  const response = await fetch(path, { ...options, headers, credentials: "same-origin", cache: "no-store" });
  const data = await response.json().catch(() => ({})) as T & { error?: string; code?: string; retryAfterMs?: number };
  if(epoch!==connectionEpoch || marker && marker!==tabSession)throw sessionChanged();
  if(response.status===401 && marker || data.code==="SESSION_CHANGED")revokeSession();
  if (!response.ok) throw new ApiError(response.status, vietnameseMessage(data.error || "Request failed.", response.status),
    data.code, Number.isFinite(data.retryAfterMs) ? data.retryAfterMs : undefined);
  if (path === "/api/auth/me") {
    const marker = response.headers.get("X-Margin-Session");
    if (!marker || tabSession && tabSession !== marker) {
      revokeSession();
      throw sessionChanged();
    }
    // An explicit /me may establish a new connection. Earlier requests
    // retain the old epoch and cannot expose results to the new account.
    revoked=false;
    tabSession = marker;
  }
  if (path === "/api/auth/disconnect") revokeSession();
  // A cookie can change while Drive is processing a request. Reopen the
  // session before exposing its result even if the original request succeeded.
  if (marker && /^\/api\/(library|artifacts|google\/picker-token|ai\/(begin|finalize|section-quiz|study)|runtime-journal\?)/.test(path) &&
      !options.keepalive) {
    await api("/api/auth/me",{signal:options.signal});
    if (epoch!==connectionEpoch || marker!==tabSession) throw sessionChanged();
  }
  return data;
}
import { vietnameseMessage } from "@/lib/shared/messages";

type Ux = { operationId?:string; id:string; kind:string; correlation:string; openId:string; occurredAt:number; ordinal:number; elapsed:number };
type Journey = { key:string; correlation:string; openId:string; started:number; ordinal:number; pending:Ux[]; gap:boolean };
let journal: Journey | undefined;
const sending = new Map<string, Promise<void>>();
const journalReadWaitMs = 1_500;
function persist(j:Journey) {
  try { sessionStorage.setItem(j.key,JSON.stringify(j.pending)); }
  catch { j.gap=true; }
}
export async function enableJournal(connection:string, file?:string) {
  if (!tabSession) return;
  const current=tabSession;
  const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(connection));
  if(current!==tabSession)return;
  const key="margin:ux:v1:"+Array.from(new Uint8Array(digest),v=>v.toString(16).padStart(2,"0")).join("");
  const j:Journey = {key,correlation:crypto.randomUUID(),openId:crypto.randomUUID(),started:Date.now(),ordinal:0,pending:[],gap:false};
  try {
    const saved = JSON.parse(sessionStorage.getItem(key) || "[]") as Ux[];
    j.pending = saved.filter(e => e.occurredAt > Date.now()-86400000).slice(-100);
    j.gap = saved.length!==j.pending.length;
    if(file) {
      const link = JSON.parse(sessionStorage.getItem(key+":"+file) || "null");
      if(link && link.at>Date.now()-86400000) j.correlation=link.id;
      sessionStorage.removeItem(key+":"+file);
    }
  } catch { j.gap=true; }
  journal=j; persist(j); void flush(j);
}
export function linkImport(file:string) {
  if(!journal)return;
  try { sessionStorage.setItem(journal.key+":"+file,JSON.stringify({at:Date.now(),id:journal.correlation})); }
  catch { journal.gap=true; }
}
function flush(j:Journey) {
  const current = sending.get(j.key);
  if (current) return current;
  const delivery = drain(j).finally(() => {
    sending.delete(j.key);
    if (journal && journal!==j && journal.key===j.key) void flush(journal);
  });
  sending.set(j.key,delivery);
  return delivery;
}

async function drain(j:Journey) {
  try {
    while (journal===j && tabSession && j.pending.length) {
      const e=j.pending[0];
      if(e.occurredAt<=Date.now()-86400000){ j.pending.shift(); j.gap=true; persist(j); continue; }
      const {id,kind,correlation,openId,occurredAt,ordinal,elapsed,operationId}=e;
      const ack=await api<{received:boolean}>("/api/runtime-journal",{method:"POST",keepalive:true,
        body:JSON.stringify({id,kind,correlation,openId,occurredAt,ordinal,elapsed,operationId})});
      if(!ack.received) throw Error();
      if(journal===j && j.pending[0]===e){ j.pending.shift(); persist(j); }
    }
  } catch { j.gap=true; }
}
export function observe(kind:string,operationId?:string) {
  const j=journal;
  if (!j || !tabSession) return;
  if(kind==="picker_open") { j.correlation=crypto.randomUUID(); j.started=Date.now(); }
  const occurredAt=Date.now();
  if(j.pending.length>=100){j.gap=true;return;}
  j.pending.push({kind,operationId,id:crypto.randomUUID(),correlation:j.correlation,openId:j.openId,
    occurredAt,ordinal:++j.ordinal,elapsed:Math.max(0,occurredAt-j.started)});
  persist(j); void flush(j);
}
function requireJournalSession(marker:string|undefined) {
  if (!marker || marker!==tabSession) throw sessionChanged();
}

async function prepareJournalRead() {
  const marker=tabSession;
  requireJournalSession(marker);
  const current=journal;
  if (current) {
    let timer:ReturnType<typeof setTimeout>|undefined;
    try {
      await Promise.race([
        flush(current),
        new Promise<void>(resolve => { timer=setTimeout(resolve,journalReadWaitMs); }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
  requireJournalSession(marker);
  return {marker,clientGap:!current || current!==journal || current.gap || current.pending.length>0};
}

export async function journeyChoices(){
  const {marker}=await prepareJournalRead();
  const choices=new Set<string>();
  const query=new URLSearchParams();
  for(let i=0;i<200;i++){
    requireJournalSession(marker);
    const page=await api<{next:string|null; events:{correlation:string|null}[]}>("/api/runtime-journal?"+query);
    requireJournalSession(marker);
    for(const event of page.events)if(event.correlation)choices.add(event.correlation);
    if(!page.next)return [...choices].reverse();
    query.set("cursor",page.next);
  }
  throw Error("Nhật ký quá dài.");
}
export async function downloadRuntime(filters = new URLSearchParams()) {
  const query = new URLSearchParams(filters);
  const {marker,clientGap}=await prepareJournalRead();
  const pages = [];
  do {
    requireJournalSession(marker);
    const page = await api<{next: string | null}>("/api/runtime-journal?" + query);
    requireJournalSession(marker);
    pages.push({...page,clientGap});
    if (!page.next) break;
    query.set("cursor",page.next);
    if (pages.length > 200) throw Error("Nhật ký quá dài.");
  } while (true);
  const link = document.createElement("a");
  link.download = "Margin-Runtime-Journal.json";
  link.href = URL.createObjectURL(new Blob([JSON.stringify(pages,null,2)],{ type:"application/json" }));
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href),60000);
}

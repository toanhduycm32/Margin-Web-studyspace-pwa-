import {verify7,revoke7,v7Requested,transaction7} from "./catalog-v7-store";
import { isAbsolute } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { Attempt } from "./section-quiz-store";
import { seal, signMap, unseal, verifyMap } from "./crypto";
import { AppError } from "./errors";
import { enrollmentWork, type SectionRequest } from "../shared/section-quiz";
import { sectionEnabled } from "./academic-profile";

export const protocol = "section-v2/sqlite-1/roles-2/parser-2/policy-2";
export const capability = "section-local/sqlite-3/quiz-7/parser-3";
export const runtimeRequested = () => process.env.MARGIN_SECTION_WORKER === "1";
export const runtimeAvailable = () => sectionEnabled(true) &&
  isAbsolute(process.env.MARGIN_RUNTIME_DB || "") && !/^[/\\]{2}/.test(process.env.MARGIN_RUNTIME_DB || "") &&
  (process.env.MARGIN_WORKER_SECRET || "").length >= 32;
export const paused = () => new AppError(409, "Chưa xác nhận worker cục bộ. Giữ tiến độ và kết nối lại.");
export type Input = Pick<SectionRequest, "documentId" | "sourceMd5" | "operationId"> & { scope: string };
export const subject = (sub: string) => signMap(["runtime-owner", sub]);
export const runId = (owner: string, operation: string) => signMap([protocol, owner, operation]);
export type State = "queued" | "running" | "paused" | "cancel_pending" | "cancelled" | "unknown" | "published";
type Job = { generation:number; command:string|null; id: string; owner: string; payload: string; state: State; fence: number; ready: number; lease: number };
export type Ticket = Job & { input: Input; quotaReadyAt?:number };

export function transaction<T>(work: (db: DatabaseSync) => T) {
  if (!runtimeAvailable() || process.env.MARGIN_STUDY_WORKFLOW==="catalog-v7") throw paused();
  const sqlite = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite");
  const db = new sqlite.DatabaseSync(process.env.MARGIN_RUNTIME_DB!);
  try {
    db.exec("PRAGMA busy_timeout=3000");
    // Isolate new stores. An older database must be quiesced, backed up and
    // validated separately. Never alter its jobs or resume with a mixed writer.
    db.exec("PRAGMA synchronous=FULL; BEGIN IMMEDIATE");
    const marker = db.prepare("PRAGMA application_id").get()?.application_id;
    const schema = db.prepare("PRAGMA user_version").get()?.user_version;
    if (marker !== 1297237810 || schema !== 3) {
      if (marker !== 0 || schema !== 0 || db.prepare("SELECT 1 FROM sqlite_schema LIMIT 1").get()) throw paused();
      db.exec(`
      CREATE TABLE jobs (id TEXT PRIMARY KEY, owner TEXT NOT NULL, payload TEXT NOT NULL, state TEXT NOT NULL,
        fence INTEGER NOT NULL, ready INTEGER NOT NULL, lease INTEGER NOT NULL, touched INTEGER NOT NULL,
        generation INTEGER NOT NULL, command TEXT);
      CREATE TABLE pulse (version TEXT PRIMARY KEY, at INTEGER NOT NULL);
      CREATE TABLE events (sequence INTEGER PRIMARY KEY AUTOINCREMENT, owner TEXT, run TEXT, event TEXT UNIQUE,
        at INTEGER, actor TEXT, kind TEXT, count INTEGER, latency INTEGER);
      CREATE INDEX event_scope ON events(owner,run,sequence);
      CREATE TABLE receipts (owner TEXT, run TEXT, attempt TEXT, payload TEXT NOT NULL, at INTEGER NOT NULL,
        PRIMARY KEY(owner,run,attempt));
      CREATE TABLE quota (owner TEXT, day TEXT, attempt TEXT, physical TEXT, task TEXT, confirmed INTEGER DEFAULT 0, sent INTEGER DEFAULT 0, PRIMARY KEY(owner,day,attempt),
        UNIQUE(owner,day,physical));
      CREATE TABLE seats (attempt TEXT PRIMARY KEY, owner TEXT NOT NULL, expires INTEGER NOT NULL);
      CREATE TABLE revocations (owner TEXT PRIMARY KEY, through INTEGER NOT NULL);
      CREATE TABLE provider (id INTEGER PRIMARY KEY, cooldown INTEGER NOT NULL);
      CREATE TABLE inference (event TEXT PRIMARY KEY, attempt TEXT, task TEXT, phase TEXT, requestedModel TEXT,
        returnedModel TEXT, effort TEXT, bytes INTEGER, inputTokens INTEGER, outputTokens INTEGER, status INTEGER,
        elapsed INTEGER, promptRevision TEXT);
      PRAGMA application_id=1297237810; PRAGMA user_version=3;`);
      if (db.prepare("PRAGMA integrity_check(1)").get()?.integrity_check !== "ok") throw paused();
    }
    const result = work(db);
    db.exec("COMMIT");
    return result;
  } finally { if (db.isTransaction) db.exec("ROLLBACK"); db.close(); }
}

export function event(db: DatabaseSync, owner: string, run: string, kind: string, key: string,
  count: number | null = null, latency: number | null = null, actor = "worker") {
  db.prepare("INSERT OR IGNORE INTO events(owner,run,event,at,actor,kind,count,latency) VALUES(?,?,?,?,?,?,?,?)")
    .run(owner, run, signMap([owner,run,actor,kind,key]), Date.now(), actor, kind, count, latency);
}

export function pulse() {
  transaction(db => {
    if (enrollmentWork()!=="section-v2/goal-link-7") throw paused();
    if (db.prepare("PRAGMA quick_check(1)").get()?.quick_check !== "ok") throw paused();
    const t = Date.now();
    db.prepare("INSERT OR REPLACE INTO pulse VALUES(?,?)").run(capability,t);
    db.prepare("DELETE FROM events WHERE at < ?").run(t - 30*86400000);
    if(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='ux_details'").get())
      db.exec("DELETE FROM ux_details WHERE NOT EXISTS (SELECT 1 FROM events e WHERE e.event=ux_details.event)");
    db.exec("DELETE FROM inference WHERE NOT EXISTS (SELECT 1 FROM events e WHERE e.event=inference.event)");
    db.prepare("DELETE FROM receipts WHERE at < ? AND run IN (SELECT id FROM jobs WHERE state='published')").run(t-30*86400000);
    db.prepare("DELETE FROM quota WHERE day < ? AND confirmed=1").run(new Date(t-30*86400000).toISOString().slice(0,10));
    db.prepare("DELETE FROM jobs WHERE state='published' AND touched < ?").run(t - 30*86400000);
  });
}

export function healthy() {
  try {
    if (!runtimeAvailable()) return false;
    const age = Date.now() - transaction(db => Number(db.prepare("SELECT at FROM pulse WHERE version=?").get(capability)?.at));
    return age >= 0 && age < 45000;
  } catch { return false; }
}

function decode(row: Job) {
  const { input, owner, version } = unseal<{input: Input; owner: string; version: string}>(row.payload);
  if (owner !== row.owner || version !== protocol || runId(owner,input.operationId) !== row.id) throw paused();
  return { ...row, input };
}
function quotaReadyAt(db:DatabaseSync,row:Job) {
  if (row.state!=="queued" && row.state!=="paused") return;
  const marker=signMap([row.owner,row.id,"worker","daily_quota",String(row.fence)]);
  return db.prepare("SELECT 1 FROM events WHERE event=?").get(marker) ? row.ready : undefined;
}

export function status(owner: string, operation: string): Ticket | null {
  return transaction(db => {
    const row = db.prepare("SELECT * FROM jobs WHERE owner=? AND id=?").get(owner, runId(owner, operation));
    if (!row) return null;
    const job=decode(row as Job), reset=quotaReadyAt(db,job);
    return reset===undefined ? job : {...job,quotaReadyAt:reset};
  });
}

export function handoff(owner: string, input: Input, resume = false, bind?: (generation:number)=>void,
  expected?:number, reconnect = false, verifiedGeneration?:number, connectedAt?:string) {
  const id = runId(owner,input.operationId);
  const accepted = transaction(db => {
    if (connectedAt!==undefined) checkGrant(db,owner,connectedAt);
    const old = db.prepare("SELECT * FROM jobs WHERE id=?").get(id) as Job | undefined;
    if (old && (signMap(decode(old).input)!==signMap(input) || old.owner !== owner)) throw paused();
    if (expected!==undefined && (old?.fence || 0)!==expected) throw paused();
    if (verifiedGeneration!==undefined && old?.generation!==verifiedGeneration) throw paused();
    const reconciled=old && verifiedGeneration===old.generation && expected===old.fence && !old.command;
    if (old && (!resume || !["cancelled","paused",...(reconnect?["queued"]:[]),
      ...(reconciled?["unknown"]:[])].includes(old.state))) return;
    const generation=(old?.generation||0)+1;
    const now = Date.now(), fence=(old?.fence||0)+1;
    const reset=old && quotaReadyAt(db,old);
    const ready=Math.max(now,reset??now);
    const payload = seal({ input, owner, version: protocol });
    db.prepare("INSERT OR REPLACE INTO jobs VALUES(?,?,?,'queued',?,?,0,?,?,NULL)")
      .run(id,owner,payload,fence,ready,now,generation);
    if (ready>now) event(db,owner,id,"daily_quota",String(fence),ready);
    event(db,owner,id,old ? "resume" : "handoff", String(old?.fence || 0));
    return generation;
  });
  if (accepted) bind?.(accepted);
  const saved = status(owner,input.operationId);
  if (!saved || saved.input.scope !== input.scope) throw paused();
  return saved.state;
}

export function claim(at?:number,bound?:(id:string,generation:number)=>boolean): Ticket | undefined {
  return transaction(db => {
    const now=at ?? Date.now();
    // Expiration cannot establish that a provider request was never sent.
    db.prepare("UPDATE jobs SET state='paused',fence=fence+1 WHERE state='running' AND lease<=?").run(now);
    const row = db.prepare(`SELECT * FROM jobs j WHERE state='queued' AND command IS NULL AND ready<=?
      ORDER BY (SELECT max(touched) FROM jobs WHERE owner=j.owner AND fence>1),ready,id`).all(now).find(r=>!bound || bound(String(r.id),Number(r.generation)));
    if (!row) return;
    const item = decode(row as Job);
    const fence = item.fence+1, lease = now+20*60000;
    if (!db.prepare(`UPDATE jobs SET state='running',fence=?,lease=?,touched=? WHERE id=? AND owner=?
        AND generation=? AND fence=? AND state='queued' AND command IS NULL AND lease<=?`)
      .run(fence,lease,now,item.id,item.owner,item.generation,item.fence,now).changes) throw paused();
    event(db,item.owner,item.id,"claim",String(fence));
    return { ...item, fence, lease, state: "running" as const };
  });
}
export function current(t: Ticket) {
  const ok = transaction(db => db.prepare("SELECT 1 FROM jobs WHERE id=? AND owner=? AND state='running' AND command IS NULL AND fence=? AND generation=? AND payload=? AND lease>?")
    .get(t.id,t.owner,t.fence,t.generation,t.payload,Date.now()));
  if (!ok) throw paused();
}
export function renew(t: Ticket) {
  const now = Date.now();
  const changed = transaction(db => db.prepare("UPDATE jobs SET lease=? WHERE id=? AND owner=? AND state='running' AND command IS NULL AND fence=? AND generation=? AND payload=? AND lease>?")
    .run(now+20*60000,t.id,t.owner,t.fence,t.generation,t.payload,now).changes);
  if (changed !== 1) throw paused();
}
export function finish(t: Ticket, state: Exclude<State,"running"|"cancelled">, ready = Date.now(), count: number | null = null, dailyQuota = false) {
  return transaction(db => {
    const result = db.prepare("UPDATE jobs SET state=?,ready=?,lease=0,touched=? WHERE id=? AND owner=? AND fence=? AND generation=? AND payload=? AND lease>? AND command IS NULL AND state='running'")
      .run(state,ready,Date.now(),t.id,t.owner,t.fence,t.generation,t.payload,Date.now());
    event(db,t.owner,t.id,result.changes ? state : "late", String(t.fence),count,Math.max(0,Date.now()-t.lease+20*60000));
    if (result.changes && dailyQuota) event(db,t.owner,t.id,"daily_quota",String(t.fence),ready);
    return Boolean(result.changes);
  });
}
function checkGrant(db:DatabaseSync,owner:string,connectedAt:string) {
  const through=db.prepare("SELECT through FROM revocations WHERE owner=?").get(owner)?.through;
  if (!(Date.parse(connectedAt)>Number(through??0))) throw paused();
}
export function verifyGrant(owner:string,connectedAt:string) {
  if(v7Requested())return transaction7(db=>verify7(db,owner,connectedAt));
  transaction(db=>checkGrant(db,owner,connectedAt));
}
export function revoke(owner:string) {
  if(v7Requested())return revoke7(owner);
  transaction(db=>{
    db.prepare(`INSERT INTO revocations VALUES(?,?)
      ON CONFLICT(owner) DO UPDATE SET through=max(through,excluded.through)`).run(owner,Date.now());
    db.prepare("UPDATE jobs SET state='paused',generation=generation+1,fence=fence+1 WHERE owner=? AND state IN ('queued','running')").run(owner);
  });
}
export function cancel(owner:string,operation:string,input?:Input, command:string=crypto.randomUUID()) {
  return transaction(db=>{
    const id=runId(owner,operation);
    const row=db.prepare("SELECT * FROM jobs WHERE id=? AND owner=?").get(id,owner) as Job|undefined;
    if(row && input && signMap(decode(row).input)!==signMap(input))throw paused();
    if(row?.state==="published")return;
    if(row?.command)return row.command;
    if(db.prepare("SELECT 1 FROM events WHERE event=?").get(signMap([owner,id,"worker","cancel_pending",command])))return;
    if(!row) {
      if(!input || operation!==input.operationId)throw paused();
      db.prepare("INSERT INTO jobs VALUES(?,?,?,'cancel_pending',1,0,0,?,1,?)").run(id,owner,
        seal({input,owner,version:protocol}),Date.now(),command);
    } else db.prepare("UPDATE jobs SET state='cancel_pending',generation=generation+1,fence=fence+1,command=? WHERE id=?").run(command,id);
    event(db,owner,id,"cancel_pending",command);
    return command;
  });
}
export function confirmCancel(owner:string,operation:string,command:string) {
  return transaction(db=>{
    const id=runId(owner,operation);
    const ok=db.prepare("UPDATE jobs SET state='cancelled' WHERE owner=? AND id=? AND command=? AND state='cancel_pending'").run(owner,id,command);
    if(ok.changes)event(db,owner,id,"cancelled",command);
    return !!ok.changes;
  });
}

type Receipt = {result:Attempt; signature:string};
const receiptValue = (sub:string, operation:string, scope:string, result:Attempt) =>
  ["provider-receipt-v1",sub,operation,scope,result];

export function readReceipt(sub:string, operation:string, scope:string, attempt:string):Receipt|undefined {
  const owner=subject(sub), run=runId(owner,operation), id=signMap([sub,attempt]);
  const row=transaction(db=>db.prepare("SELECT payload FROM receipts WHERE owner=? AND run=? AND attempt=?")
    .get(owner,run,id));
  if (!row) return;
  const receipt=unseal<Receipt>(String(row.payload));
  if (receipt.result.attempt!==attempt || !verifyMap(receiptValue(sub,operation,scope,receipt.result),receipt.signature)) throw paused();
  return receipt;
}

// Append only. A second report for the same physical request must be identical.
export function saveReceipt(sub:string, operation:string, scope:string, result:Attempt) {
  const owner=subject(sub), run=runId(owner,operation), id=signMap([sub,result.attempt]);
  const signature=signMap(receiptValue(sub,operation,scope,result));
  transaction(db=>{
    db.prepare("INSERT OR IGNORE INTO receipts VALUES(?,?,?,?,?)").run(owner,run,id,seal({result,signature}),Date.now());
    event(db,owner,run,"provider_receipt",id,result.units.length);
  });
  if (readReceipt(sub,operation,scope,result.attempt)?.signature!==signature) throw paused();
}

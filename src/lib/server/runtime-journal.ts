import { sign, verify, signMap } from "./crypto";
import { event, runId, subject, transaction, paused } from "./section-quiz-runtime-store";
import { validIntent } from "../shared/quiz-attempt";
import type { DatabaseSync } from "node:sqlite";

function metadata(db:DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS ux_details(
    event TEXT PRIMARY KEY, identity TEXT UNIQUE, correlation TEXT, openId TEXT,
    occurredAt INTEGER, ordinal INTEGER, elapsed INTEGER, fingerprint TEXT, linkedRun TEXT);
    CREATE INDEX IF NOT EXISTS ux_journey ON ux_details(correlation,event)`);
}
export type Details={ operationId?:string; correlation?:string; openId?:string; occurredAt?:number; ordinal?:number; elapsed?:number };
export function ux(sub:string,id:string,kind:string,data:Details={}) {
  if(!validIntent(id) || !["run_link","picker_open","picker_closed","picked","import_ok","import_error","read","submit","receipt","export","reopen"].includes(kind))throw paused();
  const {correlation,openId,occurredAt,ordinal,elapsed,operationId}=data;
  if (kind==="run_link" ? !correlation || typeof operationId!=="string" || !operationId.trim() || operationId.length>256
      : operationId!==undefined) throw paused();
  const extended=[correlation,openId,occurredAt,ordinal,elapsed].some(v=>v!==undefined);
  if(extended && (!validIntent(correlation)||!validIntent(openId)||
    !Number.isSafeInteger(occurredAt)||(occurredAt??-1)<0||!Number.isSafeInteger(ordinal)||(ordinal??0)<1||
    !Number.isSafeInteger(elapsed)||(elapsed??-1)<0))throw paused();
  const owner=subject(sub),identity=signMap(["ux",owner,id]);
  const linkedRun=operationId?runId(owner,operationId):null;
  const fingerprint=signMap([identity,kind,correlation,openId,occurredAt,ordinal,elapsed,linkedRun]);
  transaction(db=>{
    metadata(db);
    const prior=db.prepare("SELECT fingerprint FROM ux_details WHERE identity=?").get(identity);
    if(prior){ if(prior.fingerprint!==fingerprint)throw paused(); return; }
    event(db,owner,"library",kind,id,null,null,"client");
    db.prepare("INSERT INTO ux_details VALUES(?,?,?,?,?,?,?,?,?)").run(
      signMap([owner,"library","client",kind,id]),identity,
      correlation?signMap([owner,"journey",correlation]):null,openId?signMap([owner,"open",openId]):null,
      occurredAt??null,ordinal??null,elapsed??null,fingerprint,linkedRun);
  });
}

export function journalPage(sub:string,operation:string|null,cursor:string|null,correlation:string|null=null) {
  if(correlation!==null && (operation || !/^[a-zA-Z0-9_=-]{32,128}$/.test(correlation)))throw paused();
  const owner=subject(sub),run=operation?runId(owner,operation):"library";
  const scope=signMap(["cursor-v3",owner,run,correlation]);
  const c=cursor?verify<{scope:string;after:number;end:number}>(cursor):null;
  if(cursor!==null && (!c || c.scope!==scope || !Number.isSafeInteger(c.after) || c.after<0 ||
    !Number.isSafeInteger(c.end) || c.end<=c.after))throw paused();
  return transaction(db=>{
    metadata(db);
    const end=c?.end??Number(db.prepare("SELECT MAX(sequence) AS last FROM events WHERE owner=? AND run=?").get(owner,run)?.last||0);
    const events=db.prepare(`SELECT e.sequence,e.event,e.at,e.actor,e.kind,e.count,e.latency,
        u.correlation,u.linkedRun,u.openId,u.occurredAt,u.ordinal,coalesce(u.elapsed,i.elapsed) AS elapsed,i.attempt,i.task,i.phase,
        i.requestedModel,i.returnedModel,i.effort,i.bytes,i.inputTokens,i.outputTokens,i.status,i.promptRevision
      FROM events e LEFT JOIN ux_details u ON e.event=u.event LEFT JOIN inference i ON e.event=i.event
      WHERE e.owner=? AND e.run=? AND e.sequence>? AND e.sequence<=?
        AND (? IS NULL OR u.correlation=?) ORDER BY e.sequence LIMIT 201`)
      .all(owner,run,c?.after??0,end,correlation,correlation);
    if(c && !events.length)throw paused();
    const page=events.slice(0,200).map(row=>row.kind==="daily_quota" && typeof row.count==="number"
      ? {...row,count:null,resetAt:row.count} : row);
    return {schema:2,run,end,events:page,windowDays:30,usage:null,completeTrace:false,
      next:events.length>200?sign({scope,after:page.at(-1)!.sequence,end}):null};
  });
}

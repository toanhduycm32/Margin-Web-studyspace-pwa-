import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { AppError } from "./errors";
import { event, runtimeAvailable, transaction } from "./section-quiz-runtime-store";
import { modelPins, models, studyModels, type Model, type ModelPins, type ProviderObservation } from "./autonomous-study-provider";
import { mechanicalStudyDelivery, mechanicalStudyRuntime, nemotronOnlyRuntime, nemotronResponseModel, nemotronStudyProfile } from "./nemotron-study-profile";
import { crossEvidence, planStudy, roles, type Question, type Spec } from "./autonomous-study-design";
import type { StudySource } from "./autonomous-study-source";
import { catalogCrossRecovery, catalogPlan, catalogRecoveryPlan, catalogSummary } from "./catalog-study";
import { advanceQuality, createQualityTables, organizationRecovery, qualityModels, reopenOrganization, seedQuality, summaryRecovery } from "./catalog-study-lifecycle";
import { asRecord, sourceLessons } from "./catalog-study-quality";
import { openWireAddresses } from "./catalog-study-prompts";

export const studyEnabled = () => process.env.MARGIN_AUTONOMOUS_STUDY === "1" &&
  ["","catalog-v3","catalog-v4","catalog-v5","catalog-v6","catalog-v7"].includes(process.env.MARGIN_STUDY_WORKFLOW??"") &&
  !process.env.VERCEL && /^http:\/\/localhost(?::\d+)?\/?$/.test(process.env.APP_ORIGIN ?? "") && runtimeAvailable();
export const qualityEnabled=()=>process.env.MARGIN_STUDY_WORKFLOW==="catalog-v5" || mechanicalStudyRuntime();
export const catalogEnabled=()=>process.env.MARGIN_STUDY_WORKFLOW==="catalog-v4" || qualityEnabled();
const envNumber = (name:string, minimum:number, maximum:number, fallback:number) => {
  const n=Number(process.env[name] ?? fallback);
  return Number.isInteger(n) && n>=minimum && n<=maximum ? n : fallback;
};
const maxConcurrency = () => envNumber("MARGIN_STUDY_CONCURRENCY",1,mechanicalStudyRuntime()?18:catalogEnabled()?9:20,9);
const rpm = () => envNumber("MARGIN_STUDY_RPM",1,40,40);
const leaseMs = 210_000;
const maxRequests = () => envNumber("MARGIN_STUDY_RUN_CALLS",1,600,320);
const dayRequests = () => envNumber("AI_DAILY_CALL_LIMIT",1,5000,1000);
export type Operation = { id:string; owner:string; doc:string; md5:string; kind:"summary"|"quiz"; source:StudySource;
  pins:ModelPins & { available?:Model[] };
  created:number; finished:number|null; bank:Question[]|null; held:unknown[]|null };
type RawOperation = Omit<Operation,"source"|"pins"|"bank"|"held"> & {
  source:string; pins:string; bank:string|null; held:string|null };
type Status = "queued" | "claimed" | "sent" | "done" | "failed" | "unknown";
export type StudyTask = { id:string; op:string; spec:Spec; state:Status; token:string|null;
  tries:number; ready:number; created:number; lease:number; output:string|null; error:string|null };
type Row = Omit<StudyTask,"spec"> & { spec:string };
export type Claim = StudyTask & { token:string };

export function studyTransaction<T>(work:(db:DatabaseSync)=>T) {
  if (!studyEnabled()) throw new AppError(404,"Luồng học liệu local chưa được bật.");
  return transaction(db => {
    db.exec(
      "CREATE TABLE IF NOT EXISTS study_v3_op(id TEXT PRIMARY KEY,owner TEXT NOT NULL,doc TEXT NOT NULL,md5 TEXT NOT NULL,kind TEXT NOT NULL,created INTEGER NOT NULL,source TEXT NOT NULL,pins TEXT NOT NULL,finished INTEGER,bank TEXT,held TEXT,UNIQUE(owner,doc,md5,kind));"+
      "CREATE TABLE IF NOT EXISTS study_v3_task(op TEXT NOT NULL,id TEXT NOT NULL,spec TEXT NOT NULL,state TEXT NOT NULL,token TEXT,tries INTEGER NOT NULL DEFAULT 0,ready INTEGER NOT NULL,created INTEGER NOT NULL,lease INTEGER NOT NULL DEFAULT 0,output TEXT,error TEXT,PRIMARY KEY(op,id));"+
      "CREATE INDEX IF NOT EXISTS study_v3_claim ON study_v3_task(state,ready,lease);"+
      "CREATE TABLE IF NOT EXISTS study_v3_attempt(token TEXT PRIMARY KEY,op TEXT NOT NULL,task TEXT NOT NULL,model TEXT NOT NULL,queued INTEGER NOT NULL,claimed INTEGER NOT NULL,sent INTEGER,finished INTEGER,observation TEXT,error TEXT);"+
      "CREATE INDEX IF NOT EXISTS study_v3_rate ON study_v3_attempt(sent);"+
      "CREATE TABLE IF NOT EXISTS study_v3_limits(id INTEGER PRIMARY KEY CHECK(id=1),cooldown INTEGER NOT NULL,reduction INTEGER NOT NULL,success INTEGER NOT NULL,upstream INTEGER,last_dispatch INTEGER NOT NULL);"+
      "INSERT OR IGNORE INTO study_v3_limits VALUES(1,0,0,0,NULL,0);"+
      "CREATE TABLE IF NOT EXISTS study_v3_practice(op TEXT NOT NULL,attempt TEXT NOT NULL,question TEXT NOT NULL,choices TEXT NOT NULL,score INTEGER NOT NULL,at INTEGER NOT NULL,PRIMARY KEY(op,attempt));"
      +"CREATE TABLE IF NOT EXISTS study_v3_revision(op TEXT PRIMARY KEY,at INTEGER NOT NULL,previous_finished INTEGER,bank TEXT,held TEXT,plan TEXT NOT NULL);"
      +"CREATE TABLE IF NOT EXISTS study_v3_context_revision(op TEXT PRIMARY KEY,at INTEGER NOT NULL,previous_finished INTEGER,bank TEXT,held TEXT,plan TEXT NOT NULL);"
      +"CREATE TABLE IF NOT EXISTS study_v4_stop(op TEXT PRIMARY KEY,at INTEGER NOT NULL);"
      +"CREATE TABLE IF NOT EXISTS study_v4_rejected_response(token TEXT PRIMARY KEY,op TEXT NOT NULL,task TEXT NOT NULL,body TEXT NOT NULL);"
      +"CREATE TABLE IF NOT EXISTS study_v4_dispatch(token TEXT PRIMARY KEY,op TEXT NOT NULL,task TEXT NOT NULL,digest TEXT NOT NULL);"
      +"CREATE INDEX IF NOT EXISTS study_v4_dispatch_lookup ON study_v4_dispatch(op,digest);"
      +"CREATE TABLE IF NOT EXISTS study_v6_ready(op TEXT NOT NULL,task TEXT NOT NULL,at INTEGER NOT NULL,PRIMARY KEY(op,task));"
      +"CREATE TABLE IF NOT EXISTS study_v6_admission(token TEXT PRIMARY KEY,configured INTEGER NOT NULL,effective INTEGER NOT NULL,rpm INTEGER NOT NULL,inFlight INTEGER NOT NULL,rolling INTEGER NOT NULL);"
    );
    createQualityTables(db);
    return work(db);
  });
}
const decode = (raw: RawOperation): Operation => ({...raw,source:JSON.parse(raw.source),pins:JSON.parse(raw.pins),
  bank:raw.bank&&JSON.parse(raw.bank),held:raw.held&&JSON.parse(raw.held)});
const task = (r: Row): StudyTask => ({...r,spec:JSON.parse(r.spec)});
export function operation(db: DatabaseSync, id: string) {
  const entry = db.prepare("SELECT * FROM study_v3_op WHERE id=?").get(id) as RawOperation|undefined;
  if (!entry) throw new Error("study-operation-missing");
  return decode(entry);
}
export function tasks(db: DatabaseSync, id: string) {
  return (db.prepare("SELECT * FROM study_v3_task WHERE op=? ORDER BY rowid").all(id) as Row[]).map(task);
}
export function getStudy(db: DatabaseSync, owner: string, doc: string, md5: string, kind: Operation["kind"]) {
  const row=db.prepare("SELECT * FROM study_v3_op WHERE owner=? AND doc=? AND md5=? AND kind=?").get(owner,doc,md5,kind) as RawOperation|undefined;
  return row && decode(row);
}
export function addTask(db:DatabaseSync, op:string, spec:Spec, at=Date.now()) {
  db.prepare("INSERT OR IGNORE INTO study_v3_task(op,id,spec,state,ready,created) VALUES(?,?,?,'queued',?,?)")
    .run(op,spec.id,JSON.stringify(spec),at,at);
}

export function addQuizToQualityStudy(db:DatabaseSync,owner:string,id:string){
  const op=operation(db,id);
  if(op.owner!==owner||op.source.workflow!=="catalog-v5")throw new AppError(409,"Lượt học này cần đúng nguồn và chủ sở hữu.");
  if(op.kind==="quiz")return;
  if(db.prepare("SELECT 1 FROM study_v4_stop WHERE op=?").get(id))throw new AppError(409,"Lượt đã dừng. Giữ nguyên kết quả đã lưu.");
  db.prepare("UPDATE study_v3_op SET kind='quiz',finished=NULL,bank=NULL,held=NULL WHERE id=? AND kind='summary'").run(id);
  seedQuality(db,operation(db,id),spec=>addTask(db,id,spec));
  event(db,owner,id,"study_quiz_requested_from_summary",id,null,null,"reader");
}
export function beginStudy(owner: string, doc: string, md5: string, kind: Operation["kind"],
  value: StudySource, requested: number, imported: number) {
  const available=studyModels();
  const quality=value.workflow==="catalog-v5";
  const nemotron = nemotronOnlyRuntime();
  const mechanical=mechanicalStudyRuntime();
  if(mechanical&&(!quality||!nemotron))throw new AppError(503,"Catalog v6 cần cấu hình Nemotron Super High.");
  if (nemotron && !quality)
    throw new AppError(503, "Cần workflow Catalog v5 cho cấu hình Nemotron Super.");
  if (quality && !nemotron && (available.length < 2 || available.some(model => !qualityModels.some(supported => model === supported))))
    throw new AppError(503,"Mở ít nhất hai model NVIDIA đã được thử reasoning cho workflow này.");
  const plan=quality?[]:value.workflow?catalogPlan(value,kind,available):planStudy(value,kind,available);
  if (plan.length > 500) throw new AppError(413, "PDF vượt phạm vi xử lý local hiện tại.");
  const pins={...modelPins(),available};
  const source:StudySource=nemotron ? {...value,profile:nemotronStudyProfile,
    ...(mechanical?{delivery:mechanicalStudyDelivery}:{})} : value;
  if(nemotron) pins.nemotron=nemotronResponseModel;
  return studyTransaction(db=>{
    const existing=getStudy(db,owner,doc,md5,kind);
    if (existing) {
      if(existing.source.workflow!==value.workflow||existing.source.delivery!==source.delivery)
        throw new AppError(409,"Workflow mới cần không gian lưu riêng.");
      return existing.id;
    }
    if(quality){
      const previous=getStudy(db,owner,doc,md5,kind==="quiz"?"summary":"quiz");
      if(previous?.source.workflow==="catalog-v5"){
        if(previous.source.delivery!==source.delivery)throw new AppError(409,"Workflow mới cần không gian lưu riêng.");
        if(kind==="quiz")addQuizToQualityStudy(db,owner,previous.id);
        return previous.id;
      }
    }
    const id=randomUUID();
    db.prepare("INSERT INTO study_v3_op(id,owner,doc,md5,kind,created,source,pins) VALUES(?,?,?,?,?,?,?,?)")
      .run(id,owner,doc,md5,kind,requested,JSON.stringify(source),JSON.stringify(pins));
    event(db,owner,id,"study_requested",id,null,Date.now()-requested,"reader");
    event(db,owner,id,"study_pdf_import",id,value.pages,imported-requested,"reader");
    event(db,owner,id,"study_indexed",id,value.sections.length,Date.now()-imported,"reader");
    plan.forEach(spec=>addTask(db,id,spec));
    if(quality) seedQuality(db,operation(db,id),spec=>addTask(db,id,spec));
    return id;
  });
}
type Limits = { cooldown:number; reduction:number; success:number; upstream:number|null; last_dispatch:number };
function currentLimits(db:DatabaseSync) {
  return db.prepare("SELECT * FROM study_v3_limits WHERE id=1").get() as Limits;
}
function terminal(state?:Status) {
  return state === "done" || state === "failed" || state === "unknown";
}
function repairableCatalogTasks(db:DatabaseSync,id:string,records:StudyTask[]) {
  if(db.prepare("SELECT 1 FROM study_v4_stop WHERE op=?").get(id)||
    db.prepare("SELECT 1 FROM study_v3_revision WHERE op=?").get(id))return new Set<string>();
  const pins=operation(db,id).pins;
  const attempted=db.prepare("SELECT task,token,error,model,observation FROM study_v3_attempt WHERE op=? AND sent IS NOT NULL AND finished IS NOT NULL AND observation IS NOT NULL")
    .all(id);
  const byToken=new Map(attempted.map(row=>[row.token,row]));
  return new Set(records.flatMap(t=>{
    if(t.state!=="failed"||!t.spec.model)return [];
    const receipt=byToken.get(t.token);
    if(!receipt||receipt.task!==t.id||receipt.error!==t.error||receipt.model!==models[t.spec.model])return [];
    const observed=JSON.parse(receipt.observation as string) as ProviderObservation;
    if(observed.status!==200||observed.returned!==pins[t.spec.model])return [];
    const finish=observed.finish;
    const knowledge=t.spec.phase==="group"&&(finish==="stop"&&
      ["knowledge-contract","knowledge-without-source"].includes(t.error??"")||finish==="length"&&t.error==="truncated");
    const quiz=roles.some(role=>role===t.spec.phase)&&finish==="length"&&t.error==="truncated";
    return knowledge||quiz?[t.id]:[];
  }));
}

export function recoveryAvailable(db:DatabaseSync,id:string,records=tasks(db,id)) {
  const op=operation(db,id);
  if(nemotronOnlyRuntime()&&op.source.profile!==nemotronStudyProfile)return false;
  if(op.source.delivery===mechanicalStudyDelivery) return !db.prepare("SELECT 1 FROM study_v4_stop WHERE op=?").get(id)&&
    !!(organizationRecovery(db,op,records)??summaryRecovery(db,op,records));
  if(op.source.workflow==="catalog-v5") return !!(organizationRecovery(db,op,records)??summaryRecovery(db,op,records))||
    canRecoverStrictSlots(db,op,records)&&(missingReviewRecovery(db,op).length>0||unservedCrossAuthors(db,op,records).length>0||
      citableSummaryParts(db,op,records).length>0);
  if(records.some(t=>t.spec.workflow==="catalog-v4")){
    if(!records.every(t=>terminal(t.state)))return false;
    const op=operation(db,id);
    return catalogRecoveryPlan(op.source,records,repairableCatalogTasks(db,id,records)).length>0||
      crossRecovery(db,op,records).length>0;
  }
  if (!records.every(t=>terminal(t.state)) || !records.some(t=>t.state==="failed"&&t.error==="dependency")) return false;
  if (!db.prepare("SELECT 1 FROM study_v3_revision WHERE op=?").get(id)) return true;
  return !db.prepare("SELECT 1 FROM study_v3_context_revision WHERE op=?").get(id) &&
    records.some(t=>t.id==="organize-r1"&&t.state==="failed"&&t.error==="truncated") &&
    !!db.prepare("SELECT 1 FROM study_v3_attempt WHERE op=? AND task='organize-r1' AND finished IS NOT NULL AND observation IS NOT NULL").get(id);
}

function crossRecovery(db:DatabaseSync,op:Operation,records:StudyTask[]) {
  if(op.kind!=="quiz"||!op.finished||!op.bank?.length||
    db.prepare("SELECT 1 FROM study_v4_stop WHERE op=?").get(op.id)||
    !db.prepare("SELECT 1 FROM study_v3_revision WHERE op=?").get(op.id)||
    db.prepare("SELECT 1 FROM study_v3_context_revision WHERE op=?").get(op.id))return [];
  const writers=records.filter(t=>roles.some(role=>role===t.spec.phase));
  const writerById=new Map(writers.map(t=>[t.id,t]));
  const anchors=new Map(op.source.sections.flatMap(s=>s.anchors.map(a=>[a.id,a] as const)));
  const accepted=(question:Question)=>crossEvidence(writerById.get(question.id.replace(/-\d+$/,""))?.spec.links,
    question.options.filter(option=>option.correct),id=>anchors.get(id));
  const targets=(["Q03","Q05"] as const).filter(role=>!op.bank!.some(question=>question.role===role&&accepted(question))&&
    writers.some(t=>t.spec.phase===role&&t.state==="done"&&t.tries>0)&&!writers.some(t=>t.spec.phase===role&&t.state==="unknown"));
  const used=Number(db.prepare("SELECT count(*) AS n FROM study_v3_attempt WHERE op=? AND sent IS NOT NULL").get(op.id)?.n);
  if(maxRequests()-used<targets.length+1)return [];
  const linked=records.findLast(t=>t.spec.phase==="integrate"&&t.state==="done");
  if(!linked?.output)return [];
  const joins=[...new Map(records.filter(t=>t.spec.phase==="group-join"&&t.state==="done"&&t.spec.knowledgeGroup)
    .map(t=>[t.spec.knowledgeGroup!,{id:t.id,group:t.spec.knowledgeGroup!,sections:t.spec.sections}])).values()];
  const summary=records.findLast(t=>t.spec.phase==="summary"&&t.state==="done");
  const latest=[...new Map(writers.map(t=>[t.id.replace(/-r[12]$/,""),t.id])).values()];
  return catalogCrossRecovery(op.source,op.pins.available!,targets,JSON.parse(linked.output),joins,latest,summary?.id);
}

function canRecoverStrictSlots(db:DatabaseSync,op:Operation,records:StudyTask[]) {
  return op.source.profile===nemotronStudyProfile&&!!op.bank&&op.finished!==null&&records.every(row=>terminal(row.state))&&
    !db.prepare("SELECT 1 FROM study_v4_stop WHERE op=?").get(op.id)&&
    !db.prepare("SELECT 1 FROM study_v3_revision WHERE op=?").get(op.id);
}

function missingReviewRecovery(db:DatabaseSync,op:Operation): string[] {
  const candidates = db.prepare(`SELECT DISTINCT s.id FROM study_v5_slot s
    JOIN study_v5_history h ON h.op=s.op AND h.id=s.id AND h.revision=s.revision
    JOIN study_v3_attempt a ON a.op=s.op AND a.token=h.token
    JOIN study_v3_task t ON t.op=s.op AND t.id=a.task AND t.token=a.token
    WHERE s.op=? AND s.state='held' AND s.issue='duplicate-provider-request' AND s.reviewTry=2
      AND s.activeTask IS NULL AND s.questionBody IS NOT NULL
      AND json_extract(h.decision,'$.error')='duplicate-provider-request'
      AND a.sent IS NULL AND a.finished IS NOT NULL AND a.error='duplicate-provider-request'
      AND t.state='failed' AND json_extract(t.spec,'$.phase')='review'
      AND EXISTS (SELECT 1 FROM study_v5_history p
        JOIN study_v3_attempt b ON b.op=p.op AND b.token=p.token
        WHERE p.op=s.op AND p.id=s.id AND p.revision=s.revision AND b.sent IS NOT NULL AND b.finished IS NOT NULL
        AND b.model=? AND json_extract(b.observation,'$.returned')=? AND json_extract(b.observation,'$.status')=200
        AND json_extract(b.observation,'$.finish')='stop'
        AND json_extract(p.decision,'$.status')='unverified'
        AND json_extract(p.decision,'$.reason') IN ('review-missing-id','review-duplicate-id','review-contract'))
    ORDER BY s.id`).all(op.id,models.nemotron,nemotronResponseModel) as {id:string}[];
  return candidates.map(row=>row.id);
}

function unservedCrossAuthors(db:DatabaseSync,op:Operation,records:StudyTask[]): Spec[] {
  const stages=new Map(records.map(row=>[row.id,row]));
  const sent=db.prepare("SELECT 1 FROM study_v3_attempt WHERE op=? AND task=? AND sent IS NOT NULL");
  const sentForId=db.prepare(`SELECT 1 FROM study_v3_attempt a JOIN study_v3_task t ON t.op=a.op AND t.id=a.task
    JOIN json_each(json_extract(t.spec,'$.quality.ids')) i
    WHERE a.op=? AND a.sent IS NOT NULL AND json_extract(t.spec,'$.phase')=? AND i.value=? LIMIT 1`);
  const slot=db.prepare("SELECT 1 FROM study_v5_slot WHERE op=? AND id=? AND authorTask=? AND revision=0 AND state='held' AND issue='dependency'");
  const evidence=db.prepare(`SELECT a.observation,r.body,m.addresses FROM study_v3_attempt a
    JOIN study_v5_response r ON r.op=a.op AND r.task=a.task AND r.token=a.token
    JOIN study_v5_wire_map m ON m.op=a.op AND m.token=a.token
    WHERE a.op=? AND a.task=? AND a.token=? AND a.sent IS NOT NULL AND a.finished IS NOT NULL`);
  return records.flatMap(row=>{
    const spec=row.spec;
    if(!spec.strictOutput||(spec.phase!=="Q03"&&spec.phase!=="Q05")||row.state!=="failed"||
      row.error!=="dependency"||sent.get(op.id,row.id)||!spec.quality?.ids?.length)return [];
    const deps=spec.deps.map(id=>stages.get(id));
    const link=deps.find(dep=>dep?.spec.phase==="integrate"&&dep.state==="done"&&dep.output);
    if(!link?.token||!link.output||!deps.some(dep=>dep?.spec.phase==="quality-group"&&dep.state==="failed"))return [];
    const saved=evidence.get(op.id,link.id,link.token);
    if(!saved||typeof saved.observation!=="string"||typeof saved.body!=="string"||typeof saved.addresses!=="string")return [];
    const receipt=JSON.parse(saved.observation);
    if(receipt?.status!==200||receipt.finish!=="stop"||receipt.returned!==nemotronResponseModel||
       receipt.requestedModel!==models.nemotron)return [];
    const groups=deps.filter((dep):dep is StudyTask=>dep?.spec.phase==="quality-group"&&dep.state==="done"&&!!dep.output);
    const allowed=new Set(groups.map(group=>group.spec.knowledgeGroup));
    const groupSections=new Map(groups.flatMap(group=>group.spec.sections.map(section=>[section,group.spec.knowledgeGroup] as const)));
    const anchorGroups=new Map(op.source.sections.flatMap(section=>section.anchors.map(anchor=>[anchor.id,groupSections.get(section.key)] as const)));
    const original=openWireAddresses(asRecord(JSON.parse(saved.body)),JSON.parse(saved.addresses),true);
    if(!Array.isArray(original.links))return [];
    const witnessed=new Set(original.links.map(item=>JSON.stringify(item)));
    const {links}=JSON.parse(link.output);
    if(!Array.isArray(links)||!links.length||links.some(item=>{
      if(!witnessed.has(JSON.stringify(item))||!Array.isArray(item.groups)||item.groups.length!==2||
        item.groups[0]===item.groups[1]||!Array.isArray(item.sources)||!item.sources.length)return true;
      const cited=new Set<string|undefined>(item.sources.map((id:unknown)=>typeof id==="string"?anchorGroups.get(id):undefined));
      return item.groups.some((group:string)=>!allowed.has(group)||!cited.has(group))||
        [...cited].some(group=>!group||!allowed.has(group));
    }))return [];
    const ids=spec.quality.ids.filter(id=>slot.get(op.id,id,row.id)&&!sentForId.get(op.id,spec.phase,id));
    return ids.length ? [{...spec,id:row.id+":basis-recover",basisRecovery:true,
      deps:[...groups.map(group=>group.id),link.id],quality:{...spec.quality,ids}}] : [];
  });
}

function citableSummaryParts(db:DatabaseSync,op:Operation,records:StudyTask[]) {
  const summary=records.find(row=>row.id==="Summary"&&row.spec.strictOutput&&!row.spec.model&&terminal(row.state));
  if(!summary)return [];
  const source=new Set(op.source.sections.flatMap(section=>section.anchors.map(anchor=>anchor.id)));
  const evidence=db.prepare(`SELECT a.observation,r.body,m.addresses FROM study_v3_attempt a
    JOIN study_v4_rejected_response r ON r.token=a.token AND r.op=a.op AND r.task=a.task
    JOIN study_v5_wire_map m ON m.token=a.token AND m.op=a.op
    WHERE a.op=? AND a.task=? AND a.token=? AND a.sent IS NOT NULL AND a.finished IS NOT NULL
      AND a.error='summary-without-source'`);
  return records.flatMap(row=>{
    if(!summary.spec.deps.includes(row.id)||!row.spec.summaryPart||row.state!=="failed"||
      row.error!=="summary-without-source"||!row.token)return [];
    const saved=evidence.get(op.id,row.id,row.token);
    if(!saved||typeof saved.body!=="string"||typeof saved.addresses!=="string"||typeof saved.observation!=="string")return [];
    const receipt=JSON.parse(saved.observation);
    if(receipt.status!==200||receipt.finish!=="stop"||receipt.returned!==nemotronResponseModel||
      receipt.requestedModel!==models.nemotron)return [];
    const addresses=JSON.parse(saved.addresses) as string[];
    if(!Array.isArray(addresses)||addresses.some(id=>!source.has(id)))return [];
    const raw=openWireAddresses(asRecord(JSON.parse(saved.body)),addresses,true);
    if(!Array.isArray(raw.items))return [];
    const allowed=new Set(addresses);
    const lessons=raw.items.flatMap(item=>sourceLessons([item],allowed)??[]);
    if(!lessons.length||lessons.length===raw.items.length)return [];
    const id=row.id+":citable";
    return [{original:row.id,spec:{...row.spec,id,model:undefined,deps:[]},lessons,omitted:raw.items.length-lessons.length}];
  });
}

export function continueStudy(db:DatabaseSync,owner:string,id:string) {
  const op=operation(db,id);
  const records=tasks(db,id);
  if (op.owner!==owner||!recoveryAvailable(db,id,records)) throw new AppError(409,"Lượt này chưa đủ điều kiện phục hồi.");
  if(op.source.workflow==="catalog-v5") {
    const recovery=organizationRecovery(db,op,records);
    if(recovery)reopenOrganization(db,op,recovery,spec=>addTask(db,id,spec));
    else {
      const summary=summaryRecovery(db,op,records);
      if(summary){
        addTask(db,id,summary);
        event(db,owner,id,"study_selective_summary_recovery",summary.id,null,null,"reader");
      }else{
        if(!canRecoverStrictSlots(db,op,records))throw new AppError(409,"Thiếu biên nhận nguồn để tiếp tục phần còn mở.");
        const ids=missingReviewRecovery(db,op);
        const authored=unservedCrossAuthors(db,op,records);
        const summaryParts=citableSummaryParts(db,op,records);
        if(!ids.length&&!authored.length&&!summaryParts.length)throw new AppError(409,"Không còn phần đã xác nhận để tiếp tục an toàn.");
        db.prepare("INSERT INTO study_v3_revision VALUES(?,?,?,?,?,?)")
          .run(id,Date.now(),op.finished,JSON.stringify(op.bank),JSON.stringify(op.held),
            JSON.stringify({kind:"selective-slots",reviews:ids,authorTasks:authored.map(spec=>({id:spec.id,ids:spec.quality!.ids})),
              summaryParts:summaryParts.map(part=>({source:part.original,id:part.spec.id,kept:part.lessons.length,omitted:part.omitted}))}));
        const reopen=db.prepare("UPDATE study_v5_slot SET state='review',issue=NULL WHERE op=? AND id=? AND state='held'");
        for(const qid of ids)reopen.run(id,qid);
        const reassign=db.prepare("UPDATE study_v5_slot SET state='assigned',issue=NULL,authorTask=?,activeTask=? WHERE op=? AND id=?");
        for(const spec of authored){
          addTask(db,id,spec);
          for(const qid of spec.quality!.ids!)reassign.run(spec.id,spec.id,id,qid);
        }
        if(summaryParts.length){
          const replacements=new Map(summaryParts.map(part=>[part.original,part.spec.id]));
          for(const part of summaryParts){
            addTask(db,id,part.spec);
            db.prepare("UPDATE study_v3_task SET state='done',output=? WHERE op=? AND id=? AND state='queued'")
              .run(JSON.stringify(part.lessons),id,part.spec.id);
            event(db,owner,id,"study_selective_summary_part",part.original,part.lessons.length,null,"reader");
          }
          const original=records.find(row=>row.id==="Summary")!;
          addTask(db,id,{...original.spec,id:"Summary:citable",deps:original.spec.deps.map(dep=>replacements.get(dep)??dep)});
        }
        db.prepare("UPDATE study_v3_op SET finished=NULL WHERE id=?").run(id);
        event(db,owner,id,"study_selective_review_recovery",id,ids.length,null,"reader");
        if(authored.length)event(db,owner,id,"study_selective_author_recovery",id,
          authored.reduce((n,spec)=>n+(spec.quality?.ids?.length??0),0),null,"reader");
      }
    }
    return;
  }
  if(op.source.workflow){
    const primaryPlan=catalogRecoveryPlan(op.source,records,repairableCatalogTasks(db,id,records));
    const plan=primaryPlan.length?primaryPlan:crossRecovery(db,op,records);
    if(!plan.length)throw new AppError(409,"Không có nhóm an toàn để phục hồi.");
    const table=primaryPlan.length?"study_v3_revision":"study_v3_context_revision";
    db.prepare("INSERT INTO "+table+" VALUES(?,?,?,?,?,?)").run(id,Date.now(),op.finished,
      op.bank===null?null:JSON.stringify(op.bank),op.held===null?null:JSON.stringify(op.held),JSON.stringify(plan));
    db.prepare("UPDATE study_v3_op SET finished=NULL WHERE id=?").run(id);
    plan.forEach(spec=>addTask(db,id,spec));
    event(db,owner,id,"study_selective_recovery",id+(primaryPlan.length?"-r1":"-r2"),plan.length,null,"reader");
    return;
  }
  const contextRepair=!!db.prepare("SELECT 1 FROM study_v3_revision WHERE op=?").get(id);
  const suffix=contextRepair?"-r2":"-r1";
  const revision=contextRepair?"study_v3_context_revision":"study_v3_revision";
  const effective=[...new Map(records.map(t=>[t.id.replace(/-r1$/,""),t])).values()];
  const remap=new Map<string,string>();
  const repaired:Spec[]=[];
  for(const row of effective) {
    if (row.spec.phase==="pool"||row.spec.phase==="bank"||row.spec.phase==="blind") continue;
    const prerequisitesSkipped=row.state==="failed"&&row.error==="dependency";
    const knownInvalidSection=row.state==="failed"&&row.spec.phase==="section"&&
      ["knowledge-without-source","truncated","output-contract","contract"].includes(row.error??"")&&
      !!db.prepare("SELECT 1 FROM study_v3_attempt WHERE op=? AND task=? AND observation IS NOT NULL AND finished IS NOT NULL")
        .get(id,row.id);
    if (!prerequisitesSkipped&&!(!contextRepair&&knownInvalidSection)&&!(contextRepair&&row.id==="organize-r1")) continue;
    const repairedId=row.id.replace(/-r1$/,"")+suffix;
    remap.set(row.id,repairedId);
    repaired.push({...row.spec,id:repairedId,deps:row.spec.deps.map(k=>remap.get(k)??k),recovery:true});
  }
  const originalPool=records.findLast(t=>t.spec.phase==="pool");
  if (originalPool) repaired.push({...originalPool.spec,id:"pool"+suffix,deps:[...new Set([...originalPool.spec.deps,
    records.findLast(t=>t.spec.phase==="summary")?.id??"summary"])]
    .map(k=>remap.get(k)??k),recovery:true});
  if(!repaired.length)throw new AppError(409,"Không có tác vụ an toàn để tiếp tục.");
  db.prepare("INSERT INTO "+revision+" VALUES(?,?,?,?,?,?)").run(id,Date.now(),op.finished,
    op.bank===null?null:JSON.stringify(op.bank),op.held===null?null:JSON.stringify(op.held),JSON.stringify(repaired));
  db.prepare("UPDATE study_v3_op SET finished=NULL WHERE id=?").run(id);
  repaired.forEach(t=>addTask(db,id,t));
  event(db,owner,id,"study_selective_recovery",id+suffix,repaired.length,null,"reader");
}
export function claimStudyTasks(db:DatabaseSync, now=Date.now()): Claim[] {
  const expired=(db.prepare("SELECT * FROM study_v3_task WHERE state IN ('claimed','sent') AND lease<=?").all(now) as Row[]).map(task);
  for (const row of expired) {
    const status=row.state==="sent" ? "unknown" : "queued";
    db.prepare("UPDATE study_v3_task SET state=?,error=? WHERE op=? AND id=?")
      .run(status,status==="unknown"?"dispatch-unconfirmed":null,row.op,row.id);
    db.prepare("UPDATE study_v3_attempt SET finished=?,error=? WHERE token=? AND finished IS NULL")
      .run(now,"lease-"+status,row.token);
    event(db,studyOwner(db,row.op),row.op,"study_recovery",row.token!,status==="unknown"?1:0);
  }
  const activeQuality = db.prepare(`SELECT p.op AS id FROM study_v5_plan p JOIN study_v3_op o ON o.id=p.op
    WHERE NOT EXISTS (SELECT 1 FROM study_v4_stop z WHERE z.op=p.op)
    AND (?=0 OR json_extract(o.source,'$.delivery')=?)
    AND (o.finished IS NULL OR (NOT EXISTS (
      SELECT 1 FROM study_v3_task t WHERE t.op=p.op AND t.id='Summary' AND t.state IN ('done','failed','unknown')
    ) AND EXISTS (SELECT 1 FROM study_v3_task d WHERE d.op=p.op AND d.id IN ('D02','D02-recover')
      AND d.state IN ('queued','claimed','sent','done')) AND json_extract(o.source,'$.profile')=?))`)
    .all(Number(mechanicalStudyRuntime()),mechanicalStudyDelivery,nemotronStudyProfile) as {id:string}[];
  for (const {id} of activeQuality) advanceQuality(db,operation(db,id),tasks(db,id),spec=>addTask(db,id,spec));
  const settings=currentLimits(db);
  let capacity=Math.max(1,maxConcurrency()-settings.reduction)-Number(db.prepare(
    "SELECT count(*) AS n FROM study_v3_task WHERE state IN ('claimed','sent')").get()!.n);
  let pendingModel=Number(db.prepare(
    "SELECT count(*) AS n FROM study_v3_attempt WHERE sent IS NULL AND finished IS NULL").get()!.n);
  const supplied=new Map<string, Map<string,StudyTask>>();
  const candidates=(db.prepare(`SELECT t.* FROM study_v3_task t JOIN study_v3_op o ON o.id=t.op
    WHERE t.state='queued' AND t.ready<=? AND (?=0 OR json_extract(o.source,'$.delivery')=?)
    ORDER BY t.rowid LIMIT 3000`).all(now,Number(mechanicalStudyRuntime()),mechanicalStudyDelivery) as Row[]).map(task);
  const lane=(phase:Spec["phase"])=>phase==="Q01"?"section":phase;
  const recent=db.prepare("SELECT op,task FROM study_v3_attempt WHERE sent IS NOT NULL ORDER BY sent DESC LIMIT 9").all();
  const recentIds=new Set(recent.map(a=>String(a.op)+"\0"+String(a.task)));
  const laneCount=new Map<string,number>();
  for(const row of db.prepare("SELECT op,id,spec FROM study_v3_task WHERE state IN ('claimed','sent') OR (state IN ('done','failed','unknown') AND ready>?)").all(now-60_000)){
    const spec=JSON.parse(row.spec as string) as Spec;
    if(!spec.workflow||!spec.model)continue;
    const key=lane(spec.phase);
    if(recentIds.has(String(row.op)+"\0"+String(row.id)))laneCount.set(key,(laneCount.get(key)??0)+1);
  }
  const priority=(row:StudyTask)=>!row.spec.workflow?3:!row.spec.model?-3:row.spec.phase==="organize"?-2:
    row.spec.quality?.kind==="repair"?-1:
    (laneCount.get(lane(row.spec.phase))??0)*3+(row.spec.phase==="Q01"?1:row.spec.mechanical&&row.spec.summaryPart?6:0);
  candidates.sort((a,b)=>priority(a)-priority(b));
  const offers:Claim[]=[];
  const firstReady=db.prepare("INSERT OR IGNORE INTO study_v6_ready VALUES(?,?,?)");
  for (const row of candidates) {
    if (!supplied.has(row.op)) supplied.set(row.op,new Map(tasks(db,row.op).map(t=>[t.id,t])));
    const all=supplied.get(row.op)!;
    const status=row.spec.deps.map(id=>all.get(id)?.state);
    if (!status.every(terminal)) continue;
    const successful=status.filter(s=>s==="done").length;
    const catalogEnough=["catalog-seal","group-join","links-seal","pool","bank"].includes(row.spec.phase)||
      row.spec.phase==="summary"&&row.spec.strictOutput&&!row.spec.model||
      successful===status.length||row.spec.phase==="integrate"&&successful>=2||
      row.spec.phase==="summary"&&row.spec.deps.some((id,i)=>id.startsWith("D03")&&status[i]==="done");
    const enough=row.spec.workflow?catalogEnough:row.spec.phase==="pool"||row.spec.phase==="bank"||successful===status.length||
      row.spec.phase==="organize"&&successful>=Math.ceil(status.length*.8)||
      row.spec.phase==="group"&&all.get(row.spec.deps[0])?.state==="done"&&successful>=2||
      row.spec.phase==="integrate"&&successful>=Math.min(2,status.length)||
      row.spec.phase==="summary"&&successful>=1||
      (row.spec.phase==="Q03"||row.spec.phase==="Q05")&&all.get(row.spec.deps[0])?.state==="done"&&successful>=3;
    if (!enough) {
      db.prepare("UPDATE study_v3_task SET state='failed',error='dependency' WHERE op=? AND id=?").run(row.op,row.id);
      event(db,studyOwner(db,row.op),row.op,"study_dependency_failed",row.id);
      if(row.spec.workflow&&row.spec.phase==="summary"&&!row.spec.summaryPart)
        db.prepare("UPDATE study_v3_op SET finished=? WHERE id=? AND kind='summary' AND finished IS NULL").run(now,row.op);
      all.set(row.id,{...row,state:"failed"});
      continue;
    }
    if(row.spec.mechanical&&row.spec.model)firstReady.run(row.op,row.id,now);
    if (row.spec.model && (capacity <= 0 || pendingModel > 0 || settings.cooldown > now ||
      now < settings.last_dispatch+Math.ceil(60000/Math.min(rpm(),settings.upstream ?? 40)))) continue;
    const token=randomUUID();
    db.prepare("UPDATE study_v3_task SET state='claimed',token=?,lease=? WHERE op=? AND id=?")
      .run(token,now+leaseMs,row.op,row.id);
    if (row.spec.model) {
      db.prepare("INSERT INTO study_v3_attempt(token,op,task,model,queued,claimed) VALUES(?,?,?,?,?,?)")
        .run(token,row.op,row.id,models[row.spec.model],row.created,now);
      capacity--;
      pendingModel++;
    }
    event(db,studyOwner(db,row.op),row.op,"study_claim",token,null,now-row.created);
    offers.push({...row, token, state:"claimed"});
  }
  return offers;
}

export class AdmissionWait extends Error {
  constructor(readonly ready: number) { super("rate-window"); }
}

function studyOwner(db:DatabaseSync,id:string) {
  return String(db.prepare("SELECT owner FROM study_v3_op WHERE id=?").get(id)!.owner);
}

export function renewStudyClaim(claim:Claim,now=Date.now()) {
  return studyTransaction(db=>{
    const stopped=!!db.prepare("SELECT 1 FROM study_v4_stop WHERE op=?").get(claim.op);
    if(stopped)return "user-stop";
    const update=db.prepare("UPDATE study_v3_task SET lease=? WHERE op=? AND id=? AND token=? AND state IN ('claimed','sent') AND lease>?")
      .run(now+leaseMs,claim.op,claim.id,claim.token,now);
    return update.changes===1?"active":"claim-lost";
  });
}

export function stopStudy(db:DatabaseSync,owner:string,id:string) {
  const op=operation(db,id),now=Date.now();
  if(op.owner!==owner||!op.source.workflow)throw new AppError(409,"Lượt này không hỗ trợ dừng tại đây.");
  if(op.finished && (op.source.workflow!=="catalog-v5" || !tasks(db,id).some(row=>!terminal(row.state))))return;
  const stopped=db.prepare("INSERT OR IGNORE INTO study_v4_stop VALUES(?,?)").run(id,now);
  if(!stopped.changes)return;
  db.prepare("UPDATE study_v3_task SET state='failed',error='user-stop' WHERE op=? AND state='queued'").run(id);
  db.prepare("UPDATE study_v3_op SET finished=? WHERE id=? AND finished IS NULL").run(now,id);
  event(db,owner,id,"study_user_stop",id,null,null,"reader");
}

export function canSummarizeSaved(db:DatabaseSync,op:Operation,records:StudyTask[]) {
  if(op.source.workflow!=="catalog-v4"||!records.every(row=>terminal(row.state))||
    db.prepare("SELECT 1 FROM study_v4_stop WHERE op=?").get(op.id))return false;
  const last=records.findLast(row=>row.spec.phase==="summary");
  return last?.state==="failed"&&["truncated","prompt-budget"].includes(last.error??"")&&
    records.some(row=>row.spec.phase==="group-join"&&row.state==="done");
}

export function summarizeSaved(db:DatabaseSync,owner:string,id:string) {
  const op=operation(db,id),records=tasks(db,id);
  if(op.owner!==owner)throw new AppError(404,"Không tìm thấy lượt học local cho phiên này.");
  if(records.some(row=>row.id==="summary-from-knowledge"&&row.state==="done"))return;
  if(!canSummarizeSaved(db,op,records))throw new AppError(409,"Lượt này chưa có đủ dữ liệu đã lưu để tổng hợp.");
  const groups=[...new Map(records.filter(row=>row.spec.phase==="group-join"&&row.state==="done")
    .map(row=>[row.spec.knowledgeGroup,row])).values()];
  const map=records.find(row=>row.spec.phase==="catalog-seal"&&row.state==="done");
  const linked=records.findLast(row=>row.spec.phase==="integrate"&&row.state==="done");
  const summary=catalogSummary(op.source,groups.map(row=>JSON.parse(row.output!)),
    linked?.output?JSON.parse(linked.output):[],map?.output?JSON.parse(map.output):null);
  if(!summary.length)throw new AppError(409,"Các nhóm đã lưu chưa có ý đủ nguồn.");
  const spec:Spec={id:"summary-from-knowledge",phase:"summary",workflow:"catalog-v4",
    sections:op.source.sections.map(section=>section.key),deps:[...groups.map(row=>row.id),...(linked?[linked.id]:[])]};
  addTask(db,id,spec);
  db.prepare("UPDATE study_v3_task SET state='done',output=? WHERE op=? AND id=?").run(JSON.stringify(summary),id,spec.id);
  if(op.kind==="summary")
    db.prepare("UPDATE study_v3_op SET finished=? WHERE id=? AND finished IS NULL").run(Date.now(),id);
  event(db,owner,id,"study_summary_from_knowledge",spec.id,summary.length,null,"reader");
}

export function markStudySend(claim:Claim,digest?:string,wireAddresses?:string[]) {
  studyTransaction(db=>{
    const now=Date.now(), settings=currentLimits(db);
    if(mechanicalStudyRuntime()&&(!claim.spec.mechanical||claim.spec.phase==="review"||claim.spec.phase==="blind"))
      throw Error("legacy-runtime-send-disabled");
    if(claim.spec.workflow&&db.prepare("SELECT 1 FROM study_v4_stop WHERE op=?").get(claim.op))throw Error("user-stop");
    if(claim.spec.strictOutput){
      if(!digest||!wireAddresses)throw Error("wire-map-missing");
      const slot=db.prepare("SELECT activeTask,state,revision FROM study_v5_slot WHERE op=? AND id=?");
      const expectedState=claim.spec.phase==="review"?"review":"assigned";
      for(const id of claim.spec.quality?.ids??[]){
        const current=slot.get(claim.op,id);
        if(current?.activeTask!==claim.id||current.state!==expectedState||current.revision!==(claim.spec.quality?.revisions?.[id]??0))
          throw Error("slot-dispatch-mismatch");
      }
    }
    if(claim.spec.workflow&&digest){
      const former=db.prepare("SELECT d.task,a.observation FROM study_v4_dispatch d JOIN study_v3_attempt a ON a.token=d.token WHERE d.op=? AND d.digest=? ORDER BY a.sent DESC LIMIT 1")
        .get(claim.op,digest);
      if(former&&(former.task!==claim.id||!former.observation||JSON.parse(former.observation as string).status!==429))
        throw Error("duplicate-provider-request");
    }
    const limit=Math.min(rpm(),settings.upstream ?? 40);
    const next=Math.max(settings.cooldown,settings.last_dispatch+Math.ceil(60000/limit));
    const recent=Number(db.prepare("SELECT count(*) AS n FROM study_v3_attempt WHERE sent>?").get(now-60000)!.n);
    const configured=maxConcurrency();
    const effective=Math.max(1,configured-settings.reduction);
    const inFlight=Number(db.prepare("SELECT count(*) AS n FROM study_v3_task WHERE state='sent'").get()!.n);
    if (next>now || recent>=limit) throw new AdmissionWait(Math.max(next, now+500));
    if(inFlight>=effective)throw new AdmissionWait(now+500);
    const runUsed=Number(db.prepare("SELECT count(*) AS n FROM study_v3_attempt WHERE op=? AND sent IS NOT NULL").get(claim.op)!.n);
    const day=new Date(now).toISOString().slice(0,10), floor=Date.parse(day+"T00:00:00.000Z");
    const dayUsed=Number(db.prepare("SELECT count(*) AS n FROM study_v3_attempt WHERE sent>=?").get(floor)!.n);
    const previous=Number(db.prepare("SELECT count(*) AS n FROM quota WHERE day=? AND sent=1").get(day)!.n);
    if (runUsed>=maxRequests() || dayUsed+previous>=dayRequests()) throw new Error("request-budget");
    const saved=db.prepare("UPDATE study_v3_task SET state='sent',tries=tries+1,lease=? WHERE op=? AND id=? AND token=? AND state='claimed' AND lease>?")
      .run(now+leaseMs,claim.op,claim.id,claim.token,now);
    if (saved.changes!==1) throw new Error("stale-claim");
    db.prepare("UPDATE study_v3_attempt SET sent=? WHERE token=? AND sent IS NULL").run(now,claim.token);
    if(claim.spec.mechanical)db.prepare("INSERT INTO study_v6_admission VALUES(?,?,?,?,?,?)")
      .run(claim.token,configured,effective,limit,inFlight+1,recent+1);
    if(claim.spec.workflow&&digest)db.prepare("INSERT INTO study_v4_dispatch VALUES(?,?,?,?)")
      .run(claim.token,claim.op,claim.id,digest);
    if(claim.spec.strictOutput)db.prepare("INSERT INTO study_v5_wire_map VALUES(?,?,?)")
      .run(claim.op,claim.token,JSON.stringify(wireAddresses));
    db.prepare("UPDATE study_v3_limits SET last_dispatch=? WHERE id=1").run(now);
    event(db,studyOwner(db,claim.op),claim.op,"study_provider_intent",claim.token);
  });
}

export function resolveStudyTask(db:DatabaseSync, claim:Claim,
  result: { state:Status; output?:unknown; error?:string; ready?:number; observed?:ProviderObservation; retry?: number;
    rejectedBody?:Record<string,unknown> }) {
  const now=Date.now();
  const changed=db.prepare("UPDATE study_v3_task SET state=?,output=?,error=?,ready=?,lease=0 WHERE op=? AND id=? AND token=? AND state IN ('claimed','sent') AND lease>?")
    .run(result.state,result.output===undefined?null:JSON.stringify(result.output),result.error??null,result.ready??now,claim.op,claim.id,claim.token,now);
  if (changed.changes!==1) return false;
  if(claim.spec.workflow&&result.rejectedBody)
    db.prepare("INSERT INTO study_v4_rejected_response VALUES(?,?,?,?)").run(claim.token,claim.op,claim.id,JSON.stringify(result.rejectedBody));
  const meta=result.observed;
  db.prepare("UPDATE study_v3_attempt SET finished=?,observation=?,error=? WHERE token=?")
    .run(now,meta ? JSON.stringify(meta):null,result.error??null,claim.token);
  if (meta?.requestLimit) db.prepare("UPDATE study_v3_limits SET upstream=min(coalesce(upstream,40),?) WHERE id=1").run(meta.requestLimit);
  if (meta?.status===429) db.prepare(
    "UPDATE study_v3_limits SET cooldown=max(cooldown,?),reduction=min(reduction+1,?),success=0 WHERE id=1")
    .run(now+(result.retry??20000),maxConcurrency()-1);
  else if (meta?.status===200 && result.state==="done") db.prepare(
    "UPDATE study_v3_limits SET reduction=max(0,reduction-(success>=7)),success=CASE WHEN success>=7 THEN 0 ELSE success+1 END WHERE id=1")
    .run();
  event(db,studyOwner(db,claim.op),claim.op,"study_"+claim.spec.phase+"_"+result.state,claim.token,null,meta?.elapsed??null);
  return true;
}

import {randomUUID} from "node:crypto";
import {existsSync,lstatSync,realpathSync,openSync,closeSync} from "node:fs";
import {isAbsolute,resolve,dirname,basename} from "node:path";
import type {DatabaseSync} from "node:sqlite";
import {runtimeAvailable,paused} from "./section-quiz-runtime-store";
import {nemotronRequestModel,nemotronResponseModel,nemotronStudyProfile} from "./nemotron-study-profile";
import {digest,validateCatalog,type Catalog} from "./catalog-v7-source";
import {authorPlan,planCatalog,releasePlan,type Plan,type Task} from "./catalog-v7-plan";
import type {Basis} from "./catalog-v7-wire";
import {AppError} from "./errors";

export const v7Protocol="catalog-v7/source-first-v1/sqlite-1/wire-1";
export const v7Requested=()=>process.env.MARGIN_STUDY_WORKFLOW==="catalog-v7";
export const v7Local=()=>v7Requested()&&!process.env.VERCEL&&process.env.MARGIN_AUTONOMOUS_STUDY==="1"&&
  process.env.MARGIN_SECTION_WORKER==="1"&&runtimeAvailable()&&/^http:\/\/localhost(?::\d+)?\/?$/.test(process.env.APP_ORIGIN??"")&&
  process.env.MARGIN_STUDY_PROFILE===nemotronStudyProfile&&process.env.MARGIN_STUDY_MODELS==="nemotron"&&
  process.env.MARGIN_LOCAL_SECTION_RESPONSE_MODEL===nemotronResponseModel;
export type DB=DatabaseSync;
export type Op={id:string;owner:string;doc:string;md5:string;revision:string;nonce:string;kind:"quiz"|"summary";
  source:string;plan:string;created:number;stopped:number;fence:number;seq:number;finished:number|null;turn:number;last:number};
export type Job={op:string;id:string;lane:Task["lane"];spec:string;state:string;ready:number|null;token:string|null;lease:number;
  tries:number;basis:string|null;output:string|null;issue:string|null;plan:string};
const sqlite=()=>process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite");
const schema=1,marker=1297237815;
function canonical(path:string){
  if(!isAbsolute(path)||/^[/\\]{2}/.test(path)||resolve(path)!==path)throw paused();
  const real=existsSync(path)?realpathSync.native(path):resolve(realpathSync.native(dirname(path)),basename(path));
  const normal=(s:string)=>process.platform==="win32"?s.toLowerCase():s;
  // Windows may expand an 8.3 path. Compare the expanded names and reject
  // links at every component, including a dangling leaf before creation.
  for(let dir=dirname(path);dirname(dir)!==dir;dir=dirname(dir)){
    if(lstatSync(dir).isSymbolicLink())throw paused();
  }
  const stat=lstatSync(path,{throwIfNoEntry:false});
  if(stat&&(!stat.isFile()||stat.nlink!==1))throw paused();
  return normal(real);
}
function paths(){
  const legacy=process.env.MARGIN_RUNTIME_DB!,file=process.env.MARGIN_STUDY_V7_DB??"";
  if(!v7Local()||canonical(file)===canonical(legacy))throw paused();
  return {file,legacy};
}
function matches(db:DB,id:number,version:number){
  return db.prepare("PRAGMA application_id").get()?.application_id===id&&db.prepare("PRAGMA user_version").get()?.user_version===version;
}
export function readLegacy<T>(read:(db:DB)=>T){
  const {legacy}=paths();
  if(!existsSync(legacy))return;
  const db=new (sqlite().DatabaseSync)(legacy,{readOnly:true});
  try{
    if(!matches(db,1297237810,3))throw paused();
    return read(db);
  }finally{db.close()}
}

const ddl=[
  "CREATE TABLE study_v7_revocation(owner TEXT PRIMARY KEY,through INTEGER NOT NULL)",
  "CREATE TABLE study_v7_control(id INTEGER PRIMARY KEY,protocol TEXT,path TEXT,pulse INTEGER,cooldown INTEGER,rpm INTEGER,last INTEGER,turn INTEGER)",
  "CREATE TABLE study_v7_op(id TEXT PRIMARY KEY,owner TEXT,doc TEXT,md5 TEXT,revision TEXT,nonce TEXT,kind TEXT,source TEXT,plan TEXT,created INTEGER,stopped INTEGER DEFAULT 0,fence INTEGER DEFAULT 0,seq INTEGER DEFAULT 0,finished INTEGER,turn INTEGER DEFAULT 0,last INTEGER DEFAULT 0, UNIQUE(owner,doc,revision,nonce))",
  "CREATE UNIQUE INDEX study_v7_active ON study_v7_op(owner,doc,revision) WHERE stopped=0 AND finished IS NULL",
  "CREATE TABLE study_v7_source(hash TEXT PRIMARY KEY,body TEXT)",
  "CREATE TABLE study_v7_plan(op TEXT,hash TEXT,parent TEXT,body TEXT,PRIMARY KEY(op,hash))",
  "CREATE TABLE study_v7_slot(op TEXT,id TEXT,role TEXT,batch TEXT,state TEXT,revision INTEGER,question TEXT,issue TEXT,PRIMARY KEY(op,id))",
  "CREATE TABLE study_v7_task(op TEXT,id TEXT,lane TEXT,spec TEXT,state TEXT,ready INTEGER,token TEXT,lease INTEGER DEFAULT 0,tries INTEGER DEFAULT 0,basis TEXT,output TEXT,issue TEXT,plan TEXT,PRIMARY KEY(op,id))",
  "CREATE TABLE study_v7_attempt(token TEXT PRIMARY KEY,op TEXT,task TEXT,fence INTEGER,plan TEXT,input TEXT,claimed INTEGER,intent INTEGER,ack INTEGER,ended INTEGER,status TEXT,observation TEXT)",
  "CREATE TABLE study_v7_wire(token TEXT PRIMARY KEY,binding TEXT,payload TEXT,bytes INTEGER)",
  "CREATE TABLE study_v7_receipt(token TEXT PRIMARY KEY,raw TEXT,hash TEXT,at INTEGER,late INTEGER)",
  "CREATE TABLE study_v7_event(seq INTEGER PRIMARY KEY,op TEXT,at INTEGER,kind TEXT,detail TEXT)",
  "CREATE TABLE study_v7_practice(op TEXT,submission TEXT,question TEXT,choices TEXT,score INTEGER,at INTEGER,bank TEXT,PRIMARY KEY(op,submission))",
  "CREATE TABLE study_v7_history(op TEXT,id TEXT,token TEXT,revision INTEGER,decision TEXT,PRIMARY KEY(op,id,token))"
];
// Additive tables leave the original plan and attempt bytes readable by the
// previous build. They are used only by the new receiver and admission ledger.
const directSchema = [
  "CREATE TABLE IF NOT EXISTS study_v7_delivery(token TEXT PRIMARY KEY, op TEXT NOT NULL, observed TEXT NOT NULL, at INTEGER NOT NULL, projected INTEGER NOT NULL DEFAULT 0)",
  "CREATE TABLE IF NOT EXISTS study_v7_direct_card(op TEXT NOT NULL, id TEXT NOT NULL, slot TEXT, ordinal INTEGER NOT NULL, question TEXT NOT NULL, PRIMARY KEY(op,id))",
  "CREATE INDEX IF NOT EXISTS study_v7_direct_card_slot ON study_v7_direct_card(op,slot)",
  "CREATE TABLE IF NOT EXISTS study_v7_transport_close(token TEXT PRIMARY KEY, at INTEGER NOT NULL, evidence TEXT NOT NULL)",
  "CREATE TABLE IF NOT EXISTS study_v7_transport_owner(token TEXT PRIMARY KEY, host TEXT NOT NULL, pid INTEGER NOT NULL)"
].join(";");
export function transaction7<T>(work:(db:DB)=>T,bootstrap=false){
  const {file}=paths();
  readLegacy(()=>true);
  if(!existsSync(/* turbopackIgnore: true */ file)){
    if(!bootstrap)throw paused();
    closeSync(openSync(/* turbopackIgnore: true */ file,"wx",0o600));
  }
  const empty=lstatSync(file).size===0;
  const db=new (sqlite().DatabaseSync)(file);
  try{
    db.exec("PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL; BEGIN IMMEDIATE");
    if(!matches(db,marker,schema)){
      if(!bootstrap||!empty||!matches(db,0,0)||db.prepare("SELECT 1 FROM sqlite_schema LIMIT 1").get())throw paused();
      db.exec(ddl.join(";")+";PRAGMA application_id="+marker+";PRAGMA user_version="+schema);
      db.prepare("INSERT INTO study_v7_control VALUES(1,?,?,0,0,40,0,0)").run(v7Protocol,canonical(file));
    }
    if(!db.prepare("SELECT 1 FROM study_v7_control WHERE id=1 AND protocol=? AND path=?").get(v7Protocol,canonical(file)))throw paused();
    if(!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='study_v7_delivery'").get())db.exec(directSchema);
    const result=work(db);
    db.exec("COMMIT");
    return result;
  }finally{if(db.isTransaction)db.exec("ROLLBACK");db.close()}
}
export function verify7(db:DB,owner:string,connectedAt:string){
  const since=Date.parse(connectedAt);
  const old=readLegacy(legacy=>legacy.prepare("SELECT through FROM revocations WHERE owner=?").get(owner)?.through);
  const current=db.prepare("SELECT through FROM study_v7_revocation WHERE owner=?").get(owner)?.through;
  if(!(since>Math.max(Number(old??0),Number(current??0)))||since>Date.now())throw paused();
}
export function revoke7(owner:string){
  transaction7(db=>{
    db.prepare("INSERT INTO study_v7_revocation VALUES(?,?) ON CONFLICT(owner) DO UPDATE SET through=max(through,excluded.through)")
      .run(owner,Date.now());
    const live=db.prepare("SELECT * FROM study_v7_op WHERE owner=? AND stopped=0 AND finished IS NULL").all(owner) as Op[];
    for(const op of live)stop7(db,op);
  });
}
export function pulse7(){
  transaction7(db=>{
    if(db.prepare("PRAGMA quick_check(1)").get()?.quick_check!=="ok")throw paused();
    db.prepare("UPDATE study_v7_control SET pulse=?").run(Date.now());
  },true);
}
export function ready7(){
  try{return transaction7(db=>{
    const age=Date.now()-Number(db.prepare("SELECT pulse FROM study_v7_control").get()?.pulse);
    return age>=0&&age<45000;
  })}catch{return false}
}
export function event7(db:DB,op:string,kind:string,data:unknown){
  db.prepare("INSERT INTO study_v7_event(op,at,kind,detail) VALUES(?,?,?,?)").run(op,Date.now(),kind,JSON.stringify(data));
  db.prepare("UPDATE study_v7_op SET seq=seq+1 WHERE id=?").run(op);
}
export function get7(db:DB,id:string){
  const op=db.prepare("SELECT * FROM study_v7_op WHERE id=?").get(id) as Op|undefined;
  if(!op)throw paused();
  return op;
}
export function jobs(db:DB,op:string){return db.prepare("SELECT * FROM study_v7_task WHERE op=? ORDER BY rowid").all(op) as Job[]}
export function source7(db:DB,op:Op){
  const c=JSON.parse(String(db.prepare("SELECT body FROM study_v7_source WHERE hash=?").get(op.source)?.body)) as Catalog;
  if(digest(c)!==op.source||c.identity.owner!==op.owner||c.identity.doc!==op.doc||c.identity.revision!==op.revision||c.identity.md5!==op.md5)throw paused();
  validateCatalog(c);
  return c;
}
export function plan7(db:DB,op:string,hash:string){
  const plan=JSON.parse(String(db.prepare("SELECT body FROM study_v7_plan WHERE op=? AND hash=?").get(op,hash)?.body)) as Plan;
  if(digest(plan)!==hash||plan.version!=="source-first-v1"||
    plan.responseModel!==undefined&&plan.responseModel!==nemotronRequestModel)throw paused();
  if(plan.quizEdition!==undefined&&((plan.quizEdition!=="standalone-2"&&plan.quizEdition!=="standalone-3"&&plan.quizEdition!=="standalone-4")||plan.kind!=="quiz"||!plan.authoring)||
    plan.tasks.some(t=>t.quizEdition!==(t.ids.length||plan.quizEdition==="standalone-4"?plan.quizEdition:undefined))||
    plan.authoring!==undefined&&plan.authoring!=="og1"||
    (plan.authoring===undefined?plan.kind!==undefined:plan.kind!==(plan.target?"quiz":"summary"))||
    plan.tasks.some(t=>t.authoring!==plan.authoring||t.kind!==plan.kind||plan.authoring&&
      (t.evidenceContract!==5||(plan.kind==="quiz"?t.lane==="Summary":t.ids.length>0||t.lane.startsWith("Q")))))throw paused();
  return plan;
}

export function select7(db:DB,owner:string,doc:string,md5:string,revision:string,kind:Op["kind"],id?:string|null){
  const scope=[owner,doc,md5,revision];
  const versions=db.prepare("SELECT id,created,kind FROM study_v7_op WHERE owner=? AND doc=? AND md5=? AND revision=? ORDER BY created DESC,rowid DESC")
    .all(...scope);
  // Receipt selectors are read-only. Match the original connection as well
  // as the authenticated owner and the current Drive edition.
  const missing=()=>new AppError(404,"Không tìm thấy lượt học.");
  if(id?.startsWith("receipt:")){
    const match=/^receipt:([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}):([0-9a-f]{64})$/u.exec(id);
    if(!match)throw missing();
    const op=db.prepare(`SELECT * FROM study_v7_op WHERE owner=? AND doc=? AND md5=? AND revision=?
      AND kind=? AND nonce=?`).get(...scope,kind,match[1]) as Op|undefined;
    if(!op)throw missing();
    const connectedAt=source7(db,op).identity.connectedAt;
    if(!connectedAt||digest(connectedAt)!==match[2])throw missing();
    return {op,versions};
  }
  const op=db.prepare(`SELECT * FROM study_v7_op WHERE owner=? AND doc=? AND md5=? AND revision=?
    AND ${id==null?"kind=?":"id=?"} ORDER BY created DESC,rowid DESC LIMIT 1`).get(...scope,id??kind) as Op|undefined;
  if(id!=null&&!op)throw missing();
  return {op,versions};
}

export function writable7(db:DB,op:Op,kind:Op["kind"]){
  const plan=plan7(db,op.id,op.plan);
  if(!plan.authoring||plan.kind!==op.kind||op.kind!==kind||plan.source!==op.source)
    throw new AppError(409,"Lượt cũ hoặc khác loại chỉ có thể mở để xem.");
}

// Keep the existing per-edition writer lock, including when reopening a finished operation.
export function idle7(db:DB,owner:string,doc:string,revision:string,except?:string){
  const active=db.prepare("SELECT id,kind FROM study_v7_op WHERE owner=? AND doc=? AND revision=? AND stopped=0 AND finished IS NULL")
    .get(owner,doc,revision);
  if(active&&active.id!==except)throw new AppError(409,
    (active.kind==="quiz"?"Quiz":"Summary")+" đang chạy trên phiên bản PDF này. Bạn vẫn có thể học phần đã lưu. Hãy tạo lượt mới sau khi lượt hiện tại kết thúc.");
}
export function queue7(db:DB,op:string,plan:string,t:Task,basis?:Basis){
  const ready=t.deps.length===0;
  db.prepare("INSERT INTO study_v7_task(op,id,lane,spec,state,ready,basis,plan) VALUES(?,?,?,?,?,?,?,?)")
    .run(op,t.id,t.lane,JSON.stringify(t),ready?"ready":"waiting",ready?Date.now():null,basis?JSON.stringify(basis):null,plan);
}
function install(db:DB,id:string,plan:Plan,parent:string|null){
  const hash=digest(plan);
  db.prepare("INSERT INTO study_v7_plan VALUES(?,?,?,?)").run(id,hash,parent,JSON.stringify(plan));
  for(const t of plan.tasks){
    if(parent&&!t.ids.length)continue;
    queue7(db,id,hash,t);
    for(const slot of t.ids)db.prepare("INSERT INTO study_v7_slot VALUES(?,?,?,?,'assigned',0,NULL,NULL)").run(id,slot,t.lane,t.id);
  }
  event7(db,id,"plan",{hash,parent,target:plan.target,counts:plan.counts,protocol:v7Protocol,kind:plan.kind,authoring:plan.authoring});
}
function replay7(db:DB,op:Op,c:Catalog,kind:Op["kind"],limit?:number){
  const conflict=()=>new AppError(409,"Mã yêu cầu đã dùng cho nguồn, loại hoặc kế hoạch khác.");
  if(op.md5!==c.identity.md5||digest(c)!==op.source)throw conflict();
  const saved=source7(db,op),head=plan7(db,op.id,op.plan);
  if(head.source!==op.source||op.kind!==(head.target?"quiz":"summary"))throw conflict();
  // Only the initial Summary owned the nonce before the historical in-place Quiz extension.
  const parent=(hash:string)=>db.prepare("SELECT parent FROM study_v7_plan WHERE op=? AND hash=?").get(op.id,hash)!.parent;
  const prior=parent(op.plan);
  const hash=prior===null?op.plan:String(prior);
  const original=prior===null?head:plan7(db,op.id,hash);
  if(prior!==null&&(head.authoring||original.authoring||op.kind!=="quiz"||original.target!==0||parent(hash)!==null))
    throw conflict();
  if(kind!==(original.target?"quiz":"summary")||original.source!==op.source)throw conflict();
  const requested=original.authoring?authorPlan(saved,kind,limit,original.quizEdition):
    planCatalog(saved,kind==="quiz",limit,planContract(original),original.tasks.some(t=>t.id==="Summary-book"&&t.compactBook));
  if(original.responseModel)requested.responseModel=original.responseModel;
  if(digest(requested)!==hash)throw conflict();
  return op.id;
}

export function begin7(c:Catalog,kind:Op["kind"],nonce:string,started:number,limit?:number,preview?:string){
  const {owner,doc,md5,revision}=c.identity;
  return transaction7(db=>{
    if(c.identity.connectedAt)verify7(db,owner,c.identity.connectedAt);
    const existing=db.prepare("SELECT * FROM study_v7_op WHERE owner=? AND doc=? AND revision=? AND nonce=?")
      .get(owner,doc,revision,nonce) as Op|undefined;
    if(existing){
      const id=replay7(db,existing,c,kind,limit);
      if(preview!==undefined&&preview!==digest(authorPlan(c,kind,limit,plan7(db,id,existing.plan).quizEdition))&&
        (preview!==existing.source||plan7(db,id,existing.plan).authoring))throw new AppError(409,"Mã xem trước không khớp.");
      return id;
    }
    idle7(db,owner,doc,revision);
    const plan=releasePlan(c,kind,limit);
    if(preview!==undefined&&preview!==digest(plan))throw new AppError(409,"Xem lại loại học liệu và phân mục trước khi tạo.");
    const response=process.env.MARGIN_CATALOG_RESPONSE_MODEL;
    if(response&&response!==nemotronRequestModel&&response!==nemotronResponseModel)throw paused();
    if(response===nemotronRequestModel)plan.responseModel=response;
    const id=randomUUID();
    db.prepare("INSERT OR IGNORE INTO study_v7_source VALUES(?,?)").run(plan.source,JSON.stringify(c));
    db.prepare("INSERT INTO study_v7_op(id,owner,doc,md5,revision,nonce,kind,source,plan,created) VALUES(?,?,?,?,?,?,?,?,?,?)")
      .run(id,owner,doc,md5,revision,nonce,kind,plan.source,digest(plan),started);
    event7(db,id,"import",{started,source:plan.source});
    install(db,id,plan,null);
    return id;
  });
}
export function extend7(_db:DB,_op:Op):never{
  throw new AppError(409,"Hãy tạo Quiz bằng một yêu cầu riêng. Summary đã lưu được giữ nguyên.");
}
function planContract(plan:Plan) {
  return plan.tasks[0]?.evidenceContract===5?5:plan.tasks.find(task=>task.ids.length)?.evidenceContract;
}
export function stop7(db:DB,op:Op){
  const stopped=db.prepare("UPDATE study_v7_op SET stopped=1,fence=fence+1 WHERE id=? AND stopped=0 RETURNING fence").get(op.id);
  if(!stopped)return;
  db.prepare("UPDATE study_v7_task SET state=CASE state WHEN 'intent' THEN 'unknown' ELSE 'stopped' END WHERE op=? AND state IN ('waiting','ready','claimed','intent','paused','partitioned')").run(op.id);
  db.prepare("UPDATE study_v7_attempt SET status=CASE WHEN intent IS NULL THEN 'cancelled' ELSE 'unknown' END WHERE op=? AND ended IS NULL").run(op.id);
  db.prepare("UPDATE study_v7_slot SET state='held',issue='stopped' WHERE op=? AND question IS NULL AND state NOT IN ('held','published')").run(op.id);
  event7(db,op.id,"stop",{fence:stopped.fence});
}

// Private CJS entry point. A reader exits after one snapshot and never listens.
import {createServer} from "node:http";
import {createHash,randomBytes,randomUUID} from "node:crypto";
import {existsSync,readFileSync,realpathSync,statSync,writeFileSync,unlinkSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import type {DatabaseSync} from "node:sqlite";
import {gzipSync,gunzipSync} from "node:zlib";
import {dispatchStudy,type Envelope} from "../src/lib/server/catalog-cloud-commands";
import {validIntent} from "../src/lib/shared/quiz-attempt";
import {select7,transaction7,v7Protocol,get7,plan7,stop7,type Op} from "../src/lib/server/catalog-v7-store";
import {grade7,tick7,view7} from "../src/lib/server/catalog-v7-lifecycle";
import {nemotronRequestModel,nemotronResponseModel,nemotronStudyProfile} from "../src/lib/server/nemotron-study-profile";
import {AppError} from "../src/lib/server/errors";

const dir=process.env.MARGIN_DATA_DIR || "/study";
const file=join(dir,"catalog.sqlite"),legacy=join(dir,"legacy.sqlite");
const [mode,expected,expectedStore,readId]=process.argv.slice(2);
const sha=(bytes:Buffer|string)=>createHash("sha256").update(bytes).digest("hex");
const release=sha(readFileSync(__filename)),incarnation=randomUUID();
const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
function storeId(path:string){
  const info=statSync(path,{bigint:true});
  if(!info.isFile()||Number(info.nlink)!==1||realpathSync.native(path)!==path)throw Error("Invalid store");
  return sha(JSON.stringify([path,String(info.dev),String(info.ino)]));
}
const store=storeId(file);
if(release!==expected||store!==expectedStore)throw Error("Worker release or store changed");
const identity={release,incarnation,store,protocol:v7Protocol,schema:1,gate:"og1",mode:mode==="--read"?"reader":mode==="--control"?"control":"sender"};
const sqlite=process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite");
function snapshot<T>(path:string,marker:number,schema:number,work:(db:DatabaseSync)=>T,write=false){
  const id=storeId(path);
  if(path===file&&id!==store)throw Error("Store changed");
  const db=new sqlite.DatabaseSync(path,{readOnly:!write});
  try{
    db.exec(write?"PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL; BEGIN IMMEDIATE":"PRAGMA busy_timeout=5000; BEGIN");
    if(db.prepare("PRAGMA application_id").get()?.application_id!==marker||
       db.prepare("PRAGMA user_version").get()?.user_version!==schema||storeId(path)!==id)
      throw Error("Wrong study store");
    if(path===file&&!db.prepare("SELECT 1 FROM study_v7_control WHERE id=1 AND protocol=? AND path=?").get(v7Protocol,file))
      throw Error("Wrong study protocol");
    if(write){
      checkLedger(db);
      if(db.prepare("PRAGMA quick_check(1)").get()?.quick_check!=="ok")throw Error("Invalid storage");
    }
    const result=work(db);
    if(write){
      if(storeId(path)!==id)throw Error("Store changed");
      db.exec("COMMIT");
    }
    return result;
  }finally{if(db.isTransaction)db.exec("ROLLBACK");db.close()}
}

function checkLedger(db:DatabaseSync){
  const table=db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?");
  for(const name of ["study_v7_delivery","study_v7_direct_card","study_v7_transport_owner","study_v7_transport_close"])
    if(!table.get(name))throw Error("Study store upgrade required");
}

// No provider runtime or bootstrap. Mirror the command scope while sharing
// the store's original stop fence, immutable bank and submission receipts.
function localStudy(input:Envelope,control:boolean){
  const {owner,connectedAt,doc,md5,revision,kind,command,journal}=input;
  const denied=()=>new AppError(404,"Không tìm thấy lượt học cho phiên này.");
  const action=command?.action;
  if(typeof owner!=="string"||!owner||
    !(control?["answer","stop","disconnect"].includes(action):action==="read"))throw denied();
  if(action!=="disconnect"&&(!doc||!md5||!revision||(kind!=="quiz"&&kind!=="summary")||
    typeof connectedAt!=="string"||control&&!command.op||
    command.op!==undefined&&(typeof command.op!=="string"||!command.op||control&&command.op.startsWith("receipt:"))))throw denied();
  return snapshot(file,1297237815,1,db=>{
    if(action==="disconnect"){
      if(existsSync(legacy))snapshot(legacy,1297237810,3,()=>true);
      // Account-wide, like revoke7. This command has no document or session pin.
      db.prepare("INSERT INTO study_v7_revocation VALUES(?,?) ON CONFLICT(owner) DO UPDATE SET through=max(through,excluded.through)")
        .run(owner,Date.now());
      const live=db.prepare("SELECT * FROM study_v7_op WHERE owner=? AND stopped=0 AND finished IS NULL").all(owner) as Op[];
      for(const op of live)stop7(db,op);
      return {disconnected:true};
    }
    const old=existsSync(legacy)?snapshot(legacy,1297237810,3,prior=>
      prior.prepare("SELECT through FROM revocations WHERE owner=?").get(owner)?.through):0;
    const current=db.prepare("SELECT through FROM study_v7_revocation WHERE owner=?").get(owner)?.through;
    const since=Date.parse(connectedAt);
    if(!(since>Math.max(Number(old??0),Number(current??0)))||since>Date.now())throw denied();
    const {op,versions}=select7(db,owner,doc,md5,revision,kind,command.op);
    if(!op){
      if(control)throw denied();
      return {state:"new",kind,protocol:v7Protocol,versions};
    }
    if(control){
      if(op.kind!==kind||op.id!==command.op)throw denied();
      const plan=plan7(db,op.id,op.plan);
      if(plan.source!==op.source||(plan.target?"quiz":"summary")!==kind)throw denied();
      if(action==="answer"){
        const {question,attempt,choices,bank}=command;
        if(!question||!attempt||!validIntent(attempt)||!bank)throw denied();
        return grade7(db,op,question,attempt,choices,bank);
      }
      if(!op.stopped)stop7(db,op);
      return {...view7(db,get7(db,op.id),journal),versions};
    }
    // Older Journals have no closure table. An empty temporary view records
    // no proof of closure and leaves both the schema and live ledger intact.
    if(journal&&!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='study_v7_transport_close'").get())
      db.exec("CREATE TEMP VIEW study_v7_transport_close AS SELECT NULL token,NULL at,NULL evidence WHERE 0");
    db.exec("PRAGMA query_only=ON");
    return {...view7(db,op,journal),versions};
  },control);
}

function receive(id:string,activate?:(input:Envelope,data:unknown)=>void){
  if(!uuid.test(id)||storeId(file)!==store)throw Error("Invalid request identity");
  const path=join(tmpdir(),"margin-"+id);
  const bytes=readFileSync(path);
  unlinkSync(path);
  let result:unknown;
  try{
    const input:Envelope=JSON.parse(gunzipSync(bytes).toString());
    const data=activate&&input.command?.action!=="read"?dispatchStudy(input):localStudy(input,mode==="--control");
    activate?.(input,data);
    result={data};
  }catch(err){
    result=err instanceof AppError?{status:err.status,error:err.message}:{status:502,error:"Không xử lý được lượt học. Hãy mở lại tiến độ."};
  }
  writeFileSync(path+".out",gzipSync(JSON.stringify({identity,id,result})),{mode:0o600,flag:"wx"});
}

if(mode==="--read"){
  receive(readId);
}else if(mode==="--control"){
  // A probe alone cannot reserve the mount. A competing listener wins
  // outright, with no dispatch, no provider loop and no HTTP retry.
  snapshot(file,1297237815,1,checkLedger);
  const lock=createServer((_req,res)=>res.writeHead(503).end());
  lock.once("error",()=>{process.exitCode=1});
  lock.listen(3147,"127.0.0.1",()=>{
    try{receive(readId)}finally{lock.close()}
  });
}else if(mode==="--serve"&&process.env.NVIDIA_API_KEY){
  serve();
}else throw Error("Invalid worker mode");

function serve(){
  Object.assign(process.env,{
    APP_ORIGIN:"http://localhost:3000",
    MARGIN_STUDY_WORKFLOW:"catalog-v7", MARGIN_STUDY_PROFILE:nemotronStudyProfile,
    MARGIN_LOCAL_SECTION_RESPONSE_MODEL:nemotronResponseModel,MARGIN_CATALOG_RESPONSE_MODEL:nemotronRequestModel,
    MARGIN_STUDY_MODELS:"nemotron",MARGIN_STUDY_EVIDENCE_CONTRACT:"5",
    MARGIN_AUTONOMOUS_STUDY:"1", MARGIN_SECTION_WORKER:"1", MARGIN_SECTION_QUIZ:"1",
    MARGIN_BOUNDED_QUIZ:"1", MARGIN_KNOWLEDGE:"1", MARGIN_ACADEMIC_PROFILE:"1",
    MARGIN_STUDY_V7_DB:file,MARGIN_RUNTIME_DB:legacy,
    MARGIN_WORKER_SECRET:randomBytes(32).toString("hex"),MARGIN_STUDY_RPM:"40",
    MARGIN_STUDY_CONCURRENCY:"18", AI_DAILY_CALL_LIMIT:process.env.AI_DAILY_CALL_LIMIT || "1000"
  });
  // A previous edition can still be read in place. Admission requires the
  // existing delivery and transport ledgers, never a new empty database.
  snapshot(file,1297237815,1,checkLedger);
  const wait=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
  const prefix="/catalog/rpc/v2/"+release+"/"+incarnation+"/"+store+"/";
  let healthy=false,enabled=false,lastPulse=0;
  // Listening proves readiness to receive a command, never permission to
  // claim work. A replay of a stopped or finished op must not wake a peer.
  function ready(){
    const age=Date.now()-lastPulse;
    return healthy&&age>=0&&age<45000&&storeId(file)===store;
  }
  function activate(input:Envelope,data:unknown){
    const {command,owner,doc,md5,revision,kind}=input;
    if(enabled||command.action!=="begin"&&command.action!=="continue")return;
    const {id,authoring}=(data??{}) as {id?:string;authoring?:string};
    if(authoring!=="og1"||!id||command.action==="continue"&&command.op!==id)return;
    const allowed=transaction7(db=>db.prepare(`SELECT nonce FROM study_v7_op WHERE id=? AND owner=? AND doc=?
      AND md5=? AND revision=? AND kind=? AND stopped=0 AND finished IS NULL
      AND EXISTS (SELECT 1 FROM study_v7_task WHERE op=study_v7_op.id AND state IN ('ready','claimed','intent'))`)
      .get(id,owner,doc,md5,revision,kind));
    if(allowed&&(command.action!=="begin"||allowed.nonce===command.nonce)){
      enabled=true;
      void poll();
    }
  }
  // Exclusive loopback listener is acquired before pulse, dispatch or tick.
  // No await between checking this incarnation and synchronous dispatch.
  const server=createServer((req,res)=>{
    try{
      if(!ready()){res.writeHead(503).end();return}
      if(req.method==="GET"&&req.url==="/health"){
        res.writeHead(200,{"Content-Type":"application/json","Cache-Control":"no-store"}).end(JSON.stringify({...identity,polling:enabled}));return;
      }
      const id=req.url?.startsWith(prefix)?req.url.slice(prefix.length):"";
      if(req.method!=="POST"||!uuid.test(id)){res.writeHead(409).end();return}
      receive(id,activate);
      res.end("ok");
    }catch{res.writeHead(503).end()}
  });
  server.once("error",(error:NodeJS.ErrnoException)=>process.exit(error.code==="EADDRINUSE"?0:1));
  function pulse(){
    if(storeId(file)!==store)throw Error("Store changed");
    transaction7(db=>{
      if(db.prepare("PRAGMA quick_check(1)").get()?.quick_check!=="ok")throw Error("Invalid storage");
      db.prepare("UPDATE study_v7_control SET pulse=?").run(Date.now());
    });
  }
  async function poll(){
    for(;;){
      try{
        if(!ready())throw Error("Not ready");
        const active=transaction7(db=>db.prepare("SELECT 1 FROM study_v7_op WHERE stopped=0 AND finished IS NULL LIMIT 1").get());
        if(!active)await wait(2500);
        else if(!await tick7())await wait(500);
      }catch{
        healthy=false;
        console.warn("Catalog storage or dispatcher paused. Preserving progress.");
        await wait(3000);
      }
    }
  }
  server.listen(3147,"127.0.0.1",async()=>{
    for(;;){
      try{pulse();lastPulse=Date.now();healthy=true}
      catch{healthy=false;console.warn("Catalog storage paused.")}
      await wait(healthy?15000:3000);
    }
  });
}

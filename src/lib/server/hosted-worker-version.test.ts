import {afterEach,expect,it} from "vitest";
import {createHash,randomUUID} from "node:crypto";
import {mkdtempSync,readFileSync,realpathSync,rmSync,statSync,writeFileSync} from "node:fs";
import {createRequire} from "node:module";
import {tmpdir} from "node:os";
import {basename,join} from "node:path";
import {DatabaseSync} from "node:sqlite";
import {runInNewContext} from "node:vm";
import {gzipSync} from "node:zlib";
import {ModuleKind,ScriptTarget,transpileModule} from "typescript";
import {AppError} from "./errors";
import {validIntent} from "../shared/quiz-attempt";
import {get7,select7,stop7,v7Protocol} from "./catalog-v7-store";

// Exercise the installed sender and entry point with a private SQLite store.
// The transport, provider, projection and dispatch are synthetic.
const compile=(path:string)=>transpileModule(readFileSync(new URL(path,import.meta.url),"utf8"),
  {compilerOptions:{module:ModuleKind.CommonJS,target:ScriptTarget.ES2022}}).outputText;
const worker=compile("../../../scripts/catalog-cloud.ts"),web=compile("./hosted-sandbox.mjs");
const requireNode=createRequire(import.meta.url);
const sha=(s:string)=>createHash("sha256").update(s).digest("hex");
const dirs:string[]=[];
afterEach(()=>{for(const dir of dirs.splice(0))rmSync(dir,{recursive:true,force:true})});
const read={owner:"a",doc:"document",md5:"md5",revision:"1",kind:"summary",journal:true,
  connectedAt:"2026-01-01T00:00:00Z",command:{action:"read",op:"old"}};
const change={...read,kind:"quiz",journal:false,command:{action:"stop",op:"old"}};

const resume={...change,command:{action:"continue",op:"old"}};
function fixture(){
  const dir=mkdtempSync(join(tmpdir(),"margin-version-"));
  dirs.push(dir);
  const file=join(dir,"catalog.sqlite"),db=new DatabaseSync(file);
  try{db.exec(`PRAGMA application_id=1297237815;PRAGMA user_version=1;
    CREATE TABLE study_v7_control(id,protocol,path,pulse);
    CREATE TABLE study_v7_revocation(owner PRIMARY KEY,through);
    CREATE TABLE study_v7_op(id,owner,doc,md5,revision,kind,created,finished,stopped,nonce,fence,seq,source,plan);
    CREATE TABLE study_v7_event(seq INTEGER PRIMARY KEY,op,at,kind,detail);
    CREATE TABLE study_v7_task(op,state,issue);
    CREATE TABLE study_v7_slot(op,question,state,issue);
    CREATE TABLE study_v7_attempt(op,intent,status,ended);
    CREATE TABLE study_v7_delivery(token);
    CREATE TABLE study_v7_direct_card(id);
    CREATE TABLE study_v7_transport_owner(token);
    CREATE TABLE study_v7_transport_close(token);
    INSERT INTO study_v7_op VALUES('old','a','document','md5','1','quiz',1,1,0,'nonce',0,0,'source','bank');
    INSERT INTO study_v7_op VALUES('other','b','document','md5','1','summary',2,1,0,'other',0,0,'source','bank');`);
  db.prepare("INSERT INTO study_v7_control VALUES(1,?,?,0)").run(v7Protocol,file);
  }finally{db.close()}
  const info=statSync(file,{bigint:true});
  const store=sha(JSON.stringify([file,String(info.dev),String(info.ino)]));
  const state={events:[] as string[],controls:0,grades:0,race:false,ticks:0,dispatches:0,starts:0,posts:0,reads:0,old:false,replace:false,lost:false,code:worker,store};
  const local=(path:string)=>join(dir,basename(path));
  type Handler=(req:{url:string;method:string},res:{writeHead:(n:number)=>unknown;end:(s?:string)=>void})=>void;
  let listener:Handler|undefined;
  const invoke=(url:string,method:string)=>{
    let status=200,text="";
    const res={writeHead:(n:number)=>{status=n;return res},end:(s="")=>{text=s}};
    listener!({url,method},res);return {status,text};
  };
  const launch=(code:string,args:string[],env:Record<string,string>={})=>{
    const filename=local(args[0]);
    writeFileSync(filename,code);
    const mocks:Record<string,unknown>={
      "node:http":{createServer:(fn:Handler)=>({once:()=>{},close:()=>{},listen:(_n:number,_h:string,start:()=>void)=>{
        if(args[1]==="--control"){
          if(state.race||listener)throw Error("EADDRINUSE");
        }else{listener=fn;state.starts++}
        start();
      }})},
      "node:os":{tmpdir:()=>dir},
      // An 8.3 TEMP alias on Windows must stay short enough for SQLite.
      "node:fs":{...requireNode("node:fs"),realpathSync:{native:(s:string)=>process.platform==="win32"&&s===file?s:realpathSync.native(s)}},
      "../src/lib/shared/quiz-attempt":{validIntent},
      "../src/lib/server/catalog-cloud-commands":{dispatchStudy:(input:typeof change)=>{
        state.events.push(input.command.action);state.dispatches++;
        if(input.owner!=="a"||input.revision!=="1")throw new AppError(404,"scope");
        return {id:"old",...(dbRun(file,d=>get7(d,"old").finished===null)?{authoring:"og1"}:{})};
      }},
      "../src/lib/server/catalog-v7-store":{get7,stop7,select7,v7Protocol,plan7:()=>({target:1,source:"source"}),transaction7:(f:(d:DatabaseSync)=>unknown)=>{
        const active=new DatabaseSync(file);try{return f(active)}finally{active.close()}
      }},
      "../src/lib/server/catalog-v7-lifecycle":{tick7:()=>{state.events.push("tick");state.ticks++;return false},
        grade7:()=>{state.grades++;return {score:1}},
        view7:(d:DatabaseSync,op:{id:string},journal:boolean)=>({id:op.id,journal,readOnly:!d.isTransaction?false:
          d.prepare("PRAGMA query_only").get()?.query_only===1})},
      "../src/lib/server/nemotron-study-profile":{},
      "../src/lib/server/errors":{AppError}
    };
    runInNewContext(code,{exports:{},__filename:filename,Buffer,console,setTimeout:()=>{},
      process:{env:{MARGIN_DATA_DIR:dir,...env},argv:["node",...args],getBuiltinModule:process.getBuiltinModule},
      require:(id:string)=>mocks[id]??requireNode(id)});
  };
  const start=()=>launch(worker,["test.cjs","--serve",sha(worker),store],{NVIDIA_API_KEY:"fixture"});
  const vm={
    writeFiles:async(files:{path:string;content:Buffer}[])=>files.forEach(f=>writeFileSync(local(f.path),f.content)),
    readFileToBuffer:async({path}:{path:string})=>readFileSync(local(path)),
    runCommand:async(cmd:string|{args:string[];env?:Record<string,string>},argv?:string[])=>{
      if(typeof cmd!=="string"){
        if(cmd.args[1]==="--read"){state.reads++;expect(cmd.env).toBeUndefined()}
        if(cmd.args[1]==="--control"){state.controls++;expect(cmd.env).toBeUndefined()}
        launch(readFileSync(local(cmd.args[0]),"utf8"),cmd.args,cmd.env);
        if(cmd.args[1]==="--control"&&state.lost)throw Error("lost after commit");
        return {exitCode:0};
      }
      const [,script,...args]=argv!;
      if(script.includes("rmSync"))return {exitCode:0};
      // Execute both inline control-plane programs. Only the mount and transport are substituted.
      let exitCode=0,stdout="";
      const fetch=async(url:string,options:RequestInit)=>{
        if(new URL(url).pathname==="/health"){
          if(state.old)return new Response("ok");
          if(!listener)throw {cause:{code:"ECONNREFUSED"}};
          return new Response(invoke("/health","GET").text);
        }
        state.posts++;
        if(state.replace)start();
        const result=invoke(new URL(url).pathname,options.method!);
        if(state.lost)throw Error("lost after commit");
        return new Response(result.text,{status:result.status});
      };
      await runInNewContext(script.replace('"/study/catalog.sqlite"',()=>JSON.stringify(file)),{
        require:(id:string)=>id==="node:fs"?{statSync,realpathSync:{native:()=>file}}:requireNode(id),
        fetch,AbortSignal,process:{argv:["node",...args],exit:(n:number)=>{exitCode=n},
          stdout:{write:(s:string)=>{stdout=s}}}
      });
      return {exitCode,stdout:async()=>state.store===store?stdout:JSON.stringify({...JSON.parse(stdout),store:state.store})};
    }
  };
  const api:{callWorker?:(input:unknown)=>Promise<{status?:number;data?:unknown}>}={};
  const mocks:Record<string,unknown>={
    "./hosted-position.mjs":{},"@vercel/drives":{Drive:{getOrCreate:async()=>({region:"iad1"})}},
    "@vercel/sandbox":{Sandbox:{getOrCreate:async()=>vm}},"node:fs":{readFileSync:()=>gzipSync(state.code)}
  };
  runInNewContext(web,{exports:api,process:{env:{NVIDIA_API_KEY:"fixture"},cwd:()=>dir},Buffer,console,
    require:(id:string)=>mocks[id]??requireNode(id),setTimeout:(fn:()=>void)=>fn()});
  return {state,call:api.callWorker!,start,invoke,file,store,launch,offline:()=>{listener=undefined}};
}

it("reads an explicit prior Quiz in the same store without a sender or write, then starts only for a mutation",async()=>{
  const {call,state,file}=fixture(),before=readFileSync(file);
  expect(await call(read)).toMatchObject({data:{id:"old",journal:true,readOnly:true,versions:[{id:"old"}]}});
  expect(await call({...read,owner:"b"})).toMatchObject({status:404});
  expect(await call({...read,revision:"2"})).toMatchObject({status:404});
  expect(await call({...read,connectedAt:"invalid"})).toMatchObject({status:404});
  expect(await call({...read,command:{action:"read"}})).toMatchObject({data:{state:"new",kind:"summary"}});
  expect(state).toMatchObject({starts:0,ticks:0,dispatches:0,reads:5});
  expect(readFileSync(file).equals(before)).toBe(true);
  expect(await call(resume)).toMatchObject({data:{id:"old"}});
  expect(state).toMatchObject({starts:1,posts:1,dispatches:1});
});

it("withholds writes from legacy health 200, wrong mounts and stale cache entries",async()=>{
  const {call,state,start}=fixture();
  state.old=true;
  expect(await call(change)).toMatchObject({status:503});
  expect(await call(read)).toMatchObject({data:{id:"old"}});
  expect(state.starts).toBe(0);
  state.old=false;start();
  expect(await call(change)).toMatchObject({data:{id:"old"}});
  state.code+="\n// next release";
  expect(await call(change)).toMatchObject({status:503});
  expect(await call(change)).toMatchObject({status:503});
  state.code=worker;state.store="0".repeat(64);
  expect(await call(change)).toMatchObject({status:503});
  expect(state).toMatchObject({starts:1,dispatches:1,posts:1});
});

it("computes the running hash, rejects unversioned POST and fences a replacement between probe and command",async()=>{
  const {call,state,invoke,start,launch,store}=fixture();
  expect(()=>launch(worker,["wrong.cjs","--serve","0".repeat(64),store])).toThrow();
  start();
  const health=JSON.parse(invoke("/health","GET").text);
  expect(health).toMatchObject({release:sha(worker),protocol:v7Protocol,gate:"og1",mode:"sender",store});
  expect(invoke("/"+randomUUID(),"POST").status).toBe(409);
  state.replace=true;
  expect(await call(change)).toMatchObject({status:503});
  expect(JSON.parse(invoke("/health","GET").text).incarnation).not.toBe(health.incarnation);
  expect(state).toMatchObject({posts:1,dispatches:0});
});

it("never repeats a command when the reply was lost",async()=>{
  const {state,call}=fixture();
  state.lost=true;
  expect(await call(resume)).toMatchObject({status:503});
  expect(state).toMatchObject({starts:1,dispatches:1,posts:1});
});

it("keeps revoked and mismatched editions closed in the one-shot reader",async()=>{
  const {call,state,file}=fixture(),db=new DatabaseSync(file);
  try{
    db.prepare("INSERT INTO study_v7_revocation VALUES(?,?)").run("a",Date.parse(read.connectedAt));
  }finally{db.close()}
  expect(await call(read)).toMatchObject({status:404});
  const later={...read,connectedAt:"2026-01-02T00:00:00Z",journal:false};
  expect(await call({...later,md5:"other"})).toMatchObject({status:404});
  expect(await call(later)).toMatchObject({data:{id:"old",journal:false}});
  const wrong=new DatabaseSync(file);
  try{wrong.exec("UPDATE study_v7_control SET path='other'")}finally{wrong.close()}
  expect(await call(later)).toMatchObject({status:502});
  expect(state).toMatchObject({starts:0,dispatches:0,ticks:0});
});

function dbRun<T>(file:string,work:(db:DatabaseSync)=>T){
  const db=new DatabaseSync(file);try{return work(db)}finally{db.close()}
}
function ready(file:string){
  dbRun(file,db=>db.exec(`
    UPDATE study_v7_op SET finished=NULL;
    INSERT INTO study_v7_task VALUES('old','ready',NULL),('other','ready',NULL);`));
}
const states=(file:string)=>dbRun(file,db=>db.prepare("SELECT id,stopped,fence FROM study_v7_op ORDER BY id").all());
const untouched=[{id:"old",stopped:0,fence:0},{id:"other",stopped:0,fence:0}];
const stopped=[{id:"old",stopped:1,fence:1},untouched[1]];

it.each([{owner:"b"},{revision:"2"},{md5:"changed"},{kind:"summary"},{connectedAt:"expired"}])(
  "holds both ready ops after a denied cold stop %j",async patch=>{
    const {call,state,file}=fixture();
    ready(file);
    expect(await call({...change,...patch})).toMatchObject({status:404});
    expect(states(file)).toEqual(untouched);
    expect(state).toMatchObject({starts:0,ticks:0,posts:0,controls:1});
  });

it("commits a cold stop once before a lost result and reopens without sending",async()=>{
  const {call,state,file}=fixture();
  ready(file);
  state.lost=true;
  expect(await call(change)).toMatchObject({status:503});
  expect(state.controls).toBe(1);
  expect(states(file)).toEqual(stopped);
  state.lost=false;
  expect(await call(read)).toMatchObject({data:{id:"old",journal:true,readOnly:true}});
  expect(await call(change)).toMatchObject({data:{id:"old"}});
  expect(states(file)).toEqual(stopped);
  expect(state).toMatchObject({starts:0,posts:0,ticks:0,controls:2});
});

it("keeps cold grading and revocation owner-scoped without a provider",async()=>{
  const {state,file,call}=fixture();ready(file);
  const answer={...change,command:{action:"answer",op:"old",attempt:randomUUID(),question:"q",bank:"bank",choices:["A"]}};
  expect(await call({...answer,owner:"b"})).toMatchObject({status:404});
  expect(await call(answer)).toMatchObject({data:{score:1}});
  expect(await call({owner:"a",command:{action:"disconnect"}})).toMatchObject({data:{disconnected:true}});
  expect(await call(answer)).toMatchObject({status:404});
  expect(states(file)).toEqual(stopped);
  expect(state).toMatchObject({starts:0,posts:0,ticks:0,grades:1});
});

it("does not switch a pinned sender to cold control when the listener vanishes",async()=>{
  const {call,state,file,offline}=fixture();
  await call(resume);
  offline();
  expect(await call(change)).toMatchObject({status:503});
  expect(states(file)).toEqual(untouched);
  expect(state).toMatchObject({controls:0,posts:1,ticks:0});
});

it("does not let a denied command, a settled replay or a task without work wake another owner",async()=>{
  const {call,state,file}=fixture();ready(file);
  dbRun(file,db=>db.exec("UPDATE study_v7_task SET state='unknown' WHERE op='old'"));
  await call(resume);
  dbRun(file,db=>db.exec("UPDATE study_v7_op SET stopped=1 WHERE id='old'"));
  await call({...change,command:{action:"begin",nonce:"nonce"}});
  expect(state).toMatchObject({starts:1,ticks:0,dispatches:2});
});

it("never mutates after losing the exclusive cold port or seeing ambiguous health",async()=>{
  const {state,file,call}=fixture();ready(file);
  state.race=true;
  expect(await call(change)).toMatchObject({status:503});
  expect(states(file)).toEqual(untouched);
  state.race=false;state.old=true;
  expect(await call(change)).toMatchObject({status:503});
  expect(state).toMatchObject({controls:1,starts:0,posts:0,ticks:0});
});

it("does not poll on listener startup, rejected begin or continue, or live control",async()=>{
  const {state,file,call}=fixture();ready(file);
  for(const action of ["begin","continue"]){
    expect(await call({...change,revision:"wrong",command:{action,op:"old"}})).toMatchObject({status:404});
  }
  expect(await call(change)).toMatchObject({data:{id:"old"}});
  expect(await call(read)).toMatchObject({data:{readOnly:true}});
  expect(state).toMatchObject({starts:1,ticks:0,controls:0,posts:4});
});

it.each(["begin","continue"])("enables a single loop only after scoped %s succeeds",async action=>{
  const {state,file,call}=fixture();ready(file);
  const accepted={...change,command:{action,op:"old",nonce:"nonce"}};
  expect(await call(accepted)).toMatchObject({data:{id:"old"}});
  expect(state.events).toEqual([action,"tick"]);
  await call(accepted);
  expect(state).toMatchObject({starts:1,ticks:1,dispatches:2});
});

it("rejects replacement on a cache hit and preserves a single startup across concurrent opens",async()=>{
  const {call,state,start}=fixture();
  const replies=await Promise.all([call(resume),call(resume)]);
  expect(replies.map(r=>r.data)).toEqual([{id:"old"},{id:"old"}]);
  expect(state.starts).toBe(1);
  start();
  expect(await call(resume)).toMatchObject({status:503});
  expect(state).toMatchObject({posts:2,dispatches:2});
});

it("does not start a sender on an unmigrated ledger, but reopens its archived Journal",async()=>{
  const {state,call,file}=fixture();
  const db=new DatabaseSync(file);
  try{db.exec("DROP TABLE study_v7_transport_close")}finally{db.close()}
  const before=readFileSync(file);
  expect(await call(change)).toMatchObject({status:503});
  expect(await call(read)).toMatchObject({data:{id:"old",journal:true}});
  expect(state).toMatchObject({starts:0,dispatches:0,ticks:0});
  expect(readFileSync(file).equals(before)).toBe(true);
});

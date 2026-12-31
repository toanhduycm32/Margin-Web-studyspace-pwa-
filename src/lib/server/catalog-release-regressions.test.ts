import {beforeEach,afterEach,it,expect,vi} from "vitest";
import {DatabaseSync} from "node:sqlite";
import {randomUUID} from "node:crypto";
import {mkdtempSync,rmSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {buildCatalog,digest} from "./catalog-v7-source";
import {nemotronStudyProfile,nemotronResponseModel} from "./nemotron-study-profile";
import {planCatalog,releasePlan} from "./catalog-v7-plan";
import {dispatchStudy,type Envelope} from "./catalog-cloud-commands";
import {begin7,select7,get7,jobs,plan7,pulse7,queue7,stop7,transaction7,type DB} from "./catalog-v7-store";
import {claim7,intent7,tick7,view7,finish7,resume7} from "./catalog-v7-lifecycle";

const now=Date.UTC(2026,11,31,12);
const identity={owner:"owner",doc:"synthetic",md5:"0".repeat(32),revision:"1",fingerprint:"a".repeat(64),
  connectedAt:new Date(now-10000).toISOString()};
const catalog=(doc=identity.doc)=>buildCatalog([1,2].map(page=>({page,text:["Bài "+page+": Buồng thử","1. Kiểm định",
  ...Array.from({length:8},(_,i)=>"Mẫu của bài "+page+" chỉ đạt ở điều kiện số "+i+".")].join("\n")})),{...identity,doc});
const create=(kind:Envelope["kind"],nonce:string=randomUUID())=>begin7(catalog(),kind,nonce,now);
const read=(kind:Envelope["kind"],op?:string)=>dispatchStudy({...identity,kind,journal:false,command:{action:"read",op}});
let dir:string;
beforeEach(()=>{
  vi.useFakeTimers({toFake:["Date"]});
  vi.setSystemTime(now);
  dir=mkdtempSync(join(tmpdir(),"margin-s1-"));
  for(const [k,v] of Object.entries({APP_ORIGIN:"http://localhost:3333",VERCEL:"",NVIDIA_API_KEY:"test",
    SESSION_SECRET:Buffer.alloc(32,3).toString("base64"),MARGIN_SECTION_WORKER:"1",MARGIN_SECTION_QUIZ:"1",
    MARGIN_BOUNDED_QUIZ:"1",MARGIN_KNOWLEDGE:"1",MARGIN_LOCAL_LONG_RUNNING:"1",MARGIN_ACADEMIC_PROFILE:"1",
    MARGIN_AUTONOMOUS_STUDY:"1",MARGIN_WORKER_SECRET:"x".repeat(40),MARGIN_RUNTIME_DB:join(dir,"old.sqlite"),
    MARGIN_STUDY_V7_DB:join(dir,"new.sqlite"),MARGIN_STUDY_WORKFLOW:"catalog-v7",MARGIN_STUDY_MODELS:"nemotron",
    MARGIN_STUDY_PROFILE:nemotronStudyProfile,MARGIN_LOCAL_SECTION_RESPONSE_MODEL:nemotronResponseModel,
    MARGIN_CATALOG_RESPONSE_MODEL:"",MARGIN_STUDY_EVIDENCE_CONTRACT:"5",MARGIN_STUDY_RPM:"40",MARGIN_STUDY_CONCURRENCY:"18"}))vi.stubEnv(k,v);
  vi.stubGlobal("fetch",vi.fn(async()=>{throw Error("no network")}));
  pulse7();
});
afterEach(()=>{
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(dir,{recursive:true,force:true});
});

it("keeps Quiz and Summary separate through the default reader",()=>{
  const q=create("quiz");
  transaction7(db=>stop7(db,get7(db,q)));
  vi.setSystemTime(now+1);
  const s=begin7(catalog(),"summary",randomUUID(),now+1);
  expect(read("quiz")).toMatchObject({id:q,studyProducts:{summary:"not-requested"}});
  expect(read("summary")).toMatchObject({id:s,studyProducts:{quiz:"not-requested"}});
  transaction7(db=>{
    expect(jobs(db,q).filter(j=>j.lane==="Summary")).toHaveLength(0);
    expect(jobs(db,s).filter(j=>j.lane.startsWith("Q"))).toHaveLength(0);
  });
});

it("reads one exact receipt between older and newer operations, never latest or another scope",()=>{
  const a=create("quiz"),nonce=randomUUID();
  transaction7(db=>stop7(db,get7(db,a)));
  const b=create("quiz",nonce);
  transaction7(db=>stop7(db,get7(db,b)));
  const latest=create("quiz"),selector="receipt:"+nonce+":"+digest(identity.connectedAt);
  expect(read("quiz")).toMatchObject({id:latest});
  expect(read("quiz",a)).toMatchObject({id:a});
  expect(read("quiz",selector)).toMatchObject({id:b,state:"stopped"});
  for(const op of [selector+"!",selector+"\n","receipt:"+nonce,selector.replace(nonce,randomUUID()),"receipt:"+nonce+":"+digest("another")])
    expect(()=>read("quiz",op)).toThrow();
  for(const changed of [{owner:"other"},{doc:"elsewhere"},{revision:"2"},{md5:"f".repeat(32)},{kind:"summary" as const}])
    expect(()=>dispatchStudy({...identity,kind:"quiz",...changed,journal:false,command:{action:"read",op:selector}})).toThrow();
  const db=new DatabaseSync(join(dir,"new.sqlite"),{readOnly:true});
  try{
    const {owner,doc,md5,revision}=identity;
    const saved=select7(db,owner,doc,md5,revision,"quiz",selector).op!;
    expect(view7(db,saved)).toMatchObject({id:b,state:"stopped"});
    expect(db.prepare("SELECT count(*) n FROM study_v7_op").get()?.n).toBe(3);
    expect(db.prepare("SELECT count(*) n FROM study_v7_attempt").get()?.n).toBe(0);
  }finally{db.close()}
  expect(fetch).not.toHaveBeenCalled();
});

function seed(db:DB,op:string,n:number,at:number,closed=true){
  for(let i=0;i<n;i++){
    const token="old-"+i;
    db.prepare("INSERT INTO study_v7_attempt(token,op,task,intent,status) VALUES(?,?,?,?,'unknown')")
      .run(token,op,token,at-1);
    if(closed)db.prepare("INSERT INTO study_v7_transport_close VALUES(?,?,?)")
      .run(token,at,JSON.stringify({token,at,kind:"dedicated-dispatcher-closed"}));
  }
}

it("ages only proven closures at 60 seconds and keeps unknown debits",()=>{
  const q=create("quiz");
  transaction7(db=>seed(db,q,40,now-60000));
  const c=transaction7(db=>claim7(db,now))!;
  expect(transaction7(db=>intent7(db,c,now))).toBeUndefined();
  expect(transaction7(db=>db.prepare("SELECT count(*) n FROM study_v7_attempt WHERE status='unknown'").get()?.n)).toBe(40);
});

it("pins new plan and tasks before digest and replays only the matching request",()=>{
  const nonce=randomUUID(),q=create("quiz",nonce);
  expect(create("quiz",nonce)).toBe(q);
  expect(()=>create("summary",nonce)).toThrow(/Mã yêu cầu/);
  expect(()=>begin7(catalog(),"quiz",nonce,now,1)).toThrow();
  expect(()=>create("summary")).toThrow(/Quiz đang chạy/);
  expect(read("summary")).toMatchObject({state:"new",versions:[{id:q}]});
  expect(()=>dispatchStudy({...identity,kind:"summary",journal:false,command:{action:"stop",op:q}})).toThrow();
  const plan=transaction7(db=>plan7(db,q,get7(db,q).plan));
  expect(plan).toMatchObject({authoring:"og1",kind:"quiz"});
  expect(plan.tasks.every(t=>t.authoring==="og1"&&t.evidenceContract===5&&t.kind==="quiz")).toBe(true);
  expect(plan.tasks.some(t=>t.ids.length)).toBe(true);
  expect(plan.tasks).toEqual(releasePlan(catalog(),"quiz").tasks);
  transaction7(db=>db.prepare("UPDATE study_v7_op SET finished=? WHERE id=?").run(now,q));
  const s=create("summary");
  expect(create("quiz",nonce)).toBe(q);
  expect(()=>transaction7(db=>resume7(db,get7(db,q)))).toThrow(/Summary đang chạy/);
  expect(()=>dispatchStudy({...identity,kind:"summary",journal:false,command:{action:"extend",op:s}})).toThrow();
  expect(read("summary")).toMatchObject({id:s,kind:"summary",canAddQuiz:false});
  expect(()=>dispatchStudy({...identity,owner:"another",kind:"summary",journal:false,command:{action:"read",op:s}})).toThrow();
  expect(transaction7(db=>jobs(db,s).every(j=>JSON.parse(j.spec).kind==="summary"))).toBe(true);
});

it("replays the original nonce of a historical Summary extended to Quiz, never a sibling plan",()=>{
  const c=catalog(),nonce=randomUUID(),id=randomUUID();
  const root=planCatalog(c,false,undefined,5,false),head=planCatalog(c,true,undefined,5);
  const rootBytes=JSON.stringify(root);
  expect(rootBytes).not.toContain("authoring");
  expect(head.tasks.some(t=>t.lane==="Summary")).toBe(true);
  transaction7(db=>{
    db.prepare("INSERT INTO study_v7_source VALUES(?,?)").run(digest(c),JSON.stringify(c));
    const save=db.prepare("INSERT INTO study_v7_plan VALUES(?,?,?,?)");
    save.run(id,digest(root),null,rootBytes);
    save.run(id,digest(head),digest(root),JSON.stringify(head));
    db.prepare(`INSERT INTO study_v7_op(id,owner,doc,md5,revision,nonce,kind,source,plan,created,finished)
      VALUES(?,?,?,?,?,?,'quiz',?,?,?,?)`).run(id,identity.owner,identity.doc,identity.md5,identity.revision,nonce,digest(c),digest(head),now,now);
  });
  vi.stubEnv("MARGIN_STUDY_EVIDENCE_CONTRACT","3");
  vi.stubEnv("MARGIN_CATALOG_RESPONSE_MODEL","changed");
  expect(create("summary",nonce)).toBe(id);
  expect(begin7(c,"summary",nonce,now,undefined,digest(c))).toBe(id);
  const replay=(token:string)=>dispatchStudy({...identity,kind:"summary",journal:false,catalog:c,
    command:{action:"begin",nonce:token,preview:digest(c)}});
  expect(replay(nonce)).toMatchObject({id});
  expect(()=>replay(randomUUID())).toThrow();
  expect(()=>begin7(c,"summary",randomUUID(),now,undefined,digest(c))).toThrow();
  expect(()=>create("quiz",nonce)).toThrow();
  expect(read("summary",id)).toMatchObject({id,readOnly:true,canAddQuiz:false,bankRevision:digest(head)});
  expect(()=>dispatchStudy({...identity,kind:"summary",journal:false,command:{action:"stop",op:id}})).toThrow();
  transaction7(db=>{
    expect(jobs(db,id)).toHaveLength(0);
    expect(db.prepare("SELECT body FROM study_v7_plan WHERE hash=?").get(digest(root))?.body).toBe(rootBytes);
  });
});

it.each(["v7/5","og1"])("allows saved %s practice and explicit stop without authoring",edition=>{
  const c=catalog(),legacy=edition==="v7/5",op=legacy?randomUUID():create("quiz");
  const prior=randomUUID(),attempt=randomUUID();
  const {bank,question,right,wrong}=transaction7(db=>{
    const plan=legacy?planCatalog(c,true,undefined,5):plan7(db,op,get7(db,op).plan);
    const bank=digest(plan),task=plan.tasks.find(t=>t.ids.length)!,question=task.ids[0];
    expect(plan.authoring).toBe(legacy?undefined:"og1");
    expect(task.evidenceContract).toBe(5);
    if(legacy){
      db.prepare("INSERT INTO study_v7_source VALUES(?,?)").run(digest(c),JSON.stringify(c));
      db.prepare("INSERT INTO study_v7_plan VALUES(?,?,NULL,?)").run(op,bank,JSON.stringify(plan));
      db.prepare(`INSERT INTO study_v7_op(id,owner,doc,md5,revision,nonce,kind,source,plan,created)
        VALUES(?,?,?,?,?,?,'quiz',?,?,?)`).run(op,identity.owner,identity.doc,identity.md5,identity.revision,randomUUID(),digest(c),bank,now);
      for(const t of plan.tasks)queue7(db,op,bank,t);
      db.prepare("INSERT INTO study_v7_slot VALUES(?,?,?,?,'published',0,NULL,NULL)").run(op,question,task.lane,task.id);
    }else db.prepare("UPDATE study_v7_slot SET state='published' WHERE op=? AND id=?").run(op,question);
    const right=question+"-O1",wrong=question+"-O2",evidence=[c.blocks[0].id];
    const card={id:question,role:task.lane,stem:"Điều kiện nào đúng?",format:"select_all",count:null,gradable:true,
      explanation:"Điều kiện 1",evidence,options:[right,wrong].map((id,i)=>({id,correct:i===0,text:String(i+1),
        rationale:"Điều kiện 1",sources:evidence}))};
    db.prepare("INSERT INTO study_v7_direct_card VALUES(?,?,?,?,?)").run(op,question,question,1,JSON.stringify(card));
    db.prepare("INSERT INTO study_v7_practice VALUES(?,?,?,?,?,?,?)").run(op,prior,question,JSON.stringify([wrong]),0,now-1,bank);
    return {bank,question,right,wrong};
  });
  const snapshot=()=>transaction7(db=>({
    source:db.prepare("SELECT body FROM study_v7_source").all(),
    plans:db.prepare("SELECT * FROM study_v7_plan").all(),
    cards:db.prepare("SELECT * FROM study_v7_direct_card").all(),
    published:db.prepare("SELECT * FROM study_v7_slot WHERE state='published'").all(),
    prior:db.prepare("SELECT * FROM study_v7_practice WHERE submission=?").get(prior),
    operations:db.prepare("SELECT id,plan FROM study_v7_op").all(),
    tasks:db.prepare("SELECT id,spec,tries FROM study_v7_task ORDER BY id").all(),
    attempts:db.prepare("SELECT * FROM study_v7_attempt").all()
  }));
  const before=snapshot();
  expect(read("quiz",op)).toMatchObject({id:op,readOnly:legacy,bankRevision:bank,questions:[{id:question,gradable:true}]});
  const answer={action:"answer",op,bank,question,attempt,choices:[right]},stop={action:"stop",op};
  const send=(command:Envelope["command"],scope:Partial<Omit<Envelope,"command">>={})=>
    dispatchStudy({...identity,kind:"quiz",journal:false,...scope,command});
  for(const command of [answer,stop]){
    expect(()=>send({...command,op:undefined})).toThrow();
    for(const scope of [{owner:"other"},{connectedAt:"invalid"},{revision:"2"},{doc:"different"},{md5:"1".repeat(32)},{kind:"summary" as const}])
      expect(()=>send(command,scope)).toThrow();
  }
  if(legacy)for(const action of ["extend","continue"])expect(()=>send({action,op})).toThrow();
  expect(()=>send({...answer,bank:"stale"})).toThrow();
  expect(()=>send({...answer,choices:["unknown"]})).toThrow();
  expect(transaction7(db=>get7(db,op).stopped)).toBe(0);
  expect(read("quiz",op)).toMatchObject({history:[{question,score:0}]});
  expect(send(answer)).toMatchObject({score:1,key:[right]});
  expect(send(answer)).toMatchObject({score:1,key:[right]});
  expect(()=>send({...answer,choices:[wrong]})).toThrow();
  const stopped=send(stop);
  expect(stopped).toMatchObject({id:op,state:"stopped"});
  expect(send(stop)).toEqual(stopped);
  expect(transaction7(db=>jobs(db,op).every(j=>j.state==="stopped"))).toBe(true);
  expect(read("quiz",op)).toMatchObject({history:[{question,score:1},{question,score:0}]});
  expect(transaction7(db=>db.prepare("SELECT seq FROM study_v7_event WHERE op=? AND kind='answer'").all(op))).toHaveLength(1);
  expect(snapshot()).toEqual(before);
});

it("continues only the selected active bank without replaying its in-flight work",()=>{
  const op=create("quiz"),command={action:"continue",op};
  const send=(scope:Partial<typeof identity>={})=>dispatchStudy({...identity,...scope,kind:"quiz",journal:false,command});
  const snapshot=()=>transaction7(db=>({
    ops:db.prepare("SELECT * FROM study_v7_op").all(),tasks:jobs(db,op),
    attempts:db.prepare("SELECT * FROM study_v7_attempt").all(),
    events:db.prepare("SELECT * FROM study_v7_event").all()
  }));
  const initial=snapshot(),bankRevision=transaction7(db=>get7(db,op).plan);
  const active={id:op,bankRevision,authoring:"og1",state:"running",canStop:true,canContinue:false};
  expect(read("quiz",op)).toMatchObject(active);
  for(const scope of [{owner:"other"},{connectedAt:"invalid"},{revision:"2"},{md5:"1".repeat(32)}])
    expect(()=>send(scope)).toThrow();
  expect(send()).toMatchObject(active);
  expect(snapshot()).toEqual(initial);
  const claim=transaction7(db=>claim7(db,now))!;
  const claimed=snapshot();
  expect(send()).toMatchObject(active);
  expect(snapshot()).toEqual(claimed);
  expect(transaction7(db=>intent7(db,claim,now))).toBeUndefined();
  const sending=snapshot();
  expect(send()).toMatchObject(active);
  expect(snapshot()).toEqual(sending);
  transaction7(db=>stop7(db,get7(db,op)));
  expect(()=>send()).toThrow();
  expect(fetch).not.toHaveBeenCalled();
});

it("keeps the first stop after a lost reply, late receipt and stale operation snapshot",async()=>{
  const op=create("quiz"),command={action:"stop",op};
  const stop=()=>dispatchStudy({...identity,kind:"quiz",journal:false,command});
  const {claim,stale}=transaction7(db=>{
    const claim=claim7(db,now)!;
    expect(intent7(db,claim,now)).toBeUndefined();
    return {claim,stale:get7(db,op)};
  });
  const first=stop();
  expect(first).toMatchObject({id:op,state:"stopped",bankRevision:stale.plan});
  expect(stop()).toEqual(first);
  vi.setSystemTime(now+1);
  transaction7(db=>{
    finish7(db,claim,"late",undefined,undefined,now+1);
    db.prepare("INSERT INTO study_v7_transport_close VALUES(?,?,?)").run(claim.token,now+1,
      JSON.stringify({token:claim.token,at:now+1,kind:"dedicated-dispatcher-closed"}));
  });
  const snapshot=()=>transaction7(db=>({
    op:get7(db,op),journal:view7(db,get7(db,op),true),
    receipt:db.prepare("SELECT * FROM study_v7_receipt WHERE token=?").get(claim.token)
  }));
  const saved=snapshot();
  expect(saved).toMatchObject({op:{fence:1},journal:{attempts:[{status:"unknown"}],
    transportClosure:[{token:claim.token}]},receipt:{raw:"late",late:1}});
  transaction7(db=>stop7(db,stale));
  expect(stop()).toEqual(read("quiz",op));
  expect(snapshot()).toEqual(saved);
  expect(transaction7(db=>db.prepare("SELECT detail FROM study_v7_event WHERE op=? AND kind='stop'").all(op)))
    .toEqual([{detail:JSON.stringify({fence:1})}]);
  expect(await tick7()).toBe(false);
  expect(fetch).not.toHaveBeenCalled();
});

it("records the fence actually changed in SQLite on first stop",()=>{
  const op=create("summary");
  transaction7(db=>{
    const stale=get7(db,op);
    db.prepare("UPDATE study_v7_op SET fence=4 WHERE id=?").run(op);
    stop7(db,stale);
    expect(get7(db,op).fence).toBe(5);
    expect(db.prepare("SELECT detail FROM study_v7_event WHERE op=? AND kind='stop'").get(op))
      .toEqual({detail:JSON.stringify({fence:5})});
  });
});

it("does not downgrade published variant slots on stop",()=>{
  const id=create("quiz");
  const slot=transaction7(db=>{
    const slot=String(db.prepare("SELECT id FROM study_v7_slot WHERE op=? LIMIT 1").get(id)?.id);
    db.prepare("UPDATE study_v7_slot SET state='published',issue='conflicting-author-versions' WHERE op=? AND id=?").run(id,slot);
    for(const index of [1,2]){
      const key=slot+"~"+index;
      db.prepare("INSERT INTO study_v7_direct_card VALUES(?,?,?,?,?)").run(id,key,slot,index,
        JSON.stringify({id:key,options:[],evidence:[],gradable:false,stem:"sample "+index}));
    }
    stop7(db,get7(db,id));
    return slot;
  });
  const saved=transaction7(db=>view7(db,get7(db,id),true));
  expect(saved).toMatchObject({delivery:{visibleAssigned:1,saved:2},slots:expect.arrayContaining([
    expect.objectContaining({id:slot,state:"published",issue:"conflicting-author-versions"})])});
});

it.each(["recent","occupied","unproved","wrong-token","malformed"])("blocks tick and intent for %s",async mode=>{
  const q=create("quiz");
  transaction7(db=>{
    seed(db,q,mode==="occupied"?18:40,mode==="recent"?now-59999:now-70000,mode!=="occupied"&&mode!=="unproved");
    if(mode==="occupied")db.exec("UPDATE study_v7_attempt SET ack=intent");
    if(mode==="wrong-token")db.exec("UPDATE study_v7_transport_close SET evidence=json_set(evidence,'$.token','mismatch')");
    if(mode==="malformed")db.exec("UPDATE study_v7_transport_close SET evidence='{'");
  });
  expect(await tick7()).toBe(false);
  const c=transaction7(db=>claim7(db,now))!;
  expect(transaction7(db=>intent7(db,c,now))).toBe("capacity");
  expect(read("quiz")).toMatchObject({scheduler:{reason:mode==="recent"?"rolling":"concurrency"}});
  expect(fetch).not.toHaveBeenCalled();
});

it("honors a valid ACK even if local close came later",()=>{
  const q=create("quiz");
  transaction7(db=>{
    seed(db,q,40,now-1);
    db.exec("UPDATE study_v7_attempt SET intent=intent-70000,ack=intent-60000");
    expect(intent7(db,claim7(db,now)!,now)).toBeUndefined();
  });
});

it("drains a started request after ACK failure, persists 429 once and waits through cooldown",async()=>{
  const q=create("quiz");
  transaction7(db=>{
    seed(db,q,40,now-60000);
    db.exec("CREATE TRIGGER lose_ack BEFORE UPDATE OF ack ON study_v7_attempt BEGIN SELECT RAISE(ABORT,'fixture ack lost'); END");
  });
  const send=vi.fn(async()=>new Response(null,{status:429,headers:{"Retry-After":"25"}}));
  vi.stubGlobal("fetch",send);
  expect(await tick7()).toBe(true);
  await vi.waitFor(()=>expect(transaction7(db=>db.prepare("SELECT count(*) n FROM study_v7_transport_close").get()?.n)).toBe(41));
  expect(transaction7(db=>db.prepare("SELECT a.ack,r.late,d.projected FROM study_v7_attempt a JOIN study_v7_receipt r USING(token) JOIN study_v7_delivery d USING(token)").all()))
    .toEqual([{ack:null,late:0,projected:1}]);
  expect(read("quiz")).toMatchObject({scheduler:{reason:"cooldown",rolling:1}});
  expect(await tick7()).toBe(false);
  expect(send).toHaveBeenCalledTimes(1);
});

it("retains a stopped late receipt once with no replay or change to the frozen bank",async()=>{
  const q=create("quiz");
  const c=transaction7(db=>{
    const c=claim7(db,now)!;
    expect(intent7(db,c,now)).toBeUndefined();
    stop7(db,get7(db,q));
    return c;
  });
  for(let i=0;i<2;i++)transaction7(db=>finish7(db,c,"late",undefined,undefined,now+1));
  expect(transaction7(db=>view7(db,get7(db,q),true))).toMatchObject({
    receipts:[{late:1}],attempts:[{status:"unknown"}],delivery:{saved:0}});
  expect(await tick7()).toBe(false);
  expect(fetch).not.toHaveBeenCalled();
});

it("checks preview at the worker and pins kind in the saved wire and intent",()=>{
  const c=catalog(),nonce=randomUUID(),preview=digest(releasePlan(c,"summary"));
  const command={action:"begin",nonce,preview};
  const input={...identity,catalog:c,kind:"summary" as const,journal:true,command};
  expect(()=>dispatchStudy({...input,kind:"quiz"})).toThrow();
  const op=dispatchStudy(input);
  expect(op).toMatchObject({kind:"summary",authoring:"og1"});
  expect(dispatchStudy(input)).toEqual(op);
  const claim=transaction7(db=>claim7(db,now))!;
  transaction7(db=>{
    expect(intent7(db,claim,now)).toBeUndefined();
    const wire=db.prepare("SELECT binding FROM study_v7_wire WHERE token=?").get(claim.token);
    expect(JSON.parse(String(wire?.binding))).toMatchObject({task:{authoring:"og1",kind:"summary"}});
    const event=db.prepare("SELECT detail FROM study_v7_event WHERE op=? AND kind='intent'").get(claim.job.op);
    expect(JSON.parse(String(event?.detail))).toMatchObject({kind:"summary",authoring:"og1",lane:"D03",ids:[]});
  });
});

it("keeps a bad pending delivery isolated from its neighbour across restart",async()=>{
  create("quiz");
  const pair=transaction7(db=>{
    const tokens:string[]=[];
    for(const corrupt of [true,false]){
      const c=claim7(db,now)!;
      expect(intent7(db,c,now)).toBeUndefined();
      const meta={status:502};
      db.prepare("INSERT INTO study_v7_receipt VALUES(?,?,?,?,0)")
        .run(c.token,null,corrupt?"bad":digest([undefined,meta]),now);
      db.prepare("INSERT INTO study_v7_delivery(token,op,observed,at) VALUES(?,?,?,?)")
        .run(c.token,c.job.op,JSON.stringify({meta,kind:"unknown"}),now);
      tokens.push(c.token);
    }
    db.prepare("UPDATE study_v7_control SET cooldown=?").run(now+20000);
    return tokens;
  });
  expect(await tick7()).toBe(false);
  expect(await tick7()).toBe(false);
  const saved=transaction7(db=>db.prepare(`SELECT d.token,d.projected,a.status FROM study_v7_delivery d
    JOIN study_v7_attempt a USING(token) JOIN study_v7_receipt r USING(token) ORDER BY d.rowid`).all());
  expect(saved).toEqual([{token:pair[0],projected:-1,status:"unknown"},{token:pair[1],projected:1,status:"unknown"}]);
  expect(fetch).not.toHaveBeenCalled();
});

it("admits eighteen live intents across documents, never a nineteenth before proven closure",async()=>{
  for(let i=0;i<19;i++)begin7(catalog("synthetic-"+i),"quiz",randomUUID(),now);
  const token=transaction7(db=>{
    let first="";
    for(let i=0;i<18;i++){
      const c=claim7(db,now)!;
      expect(intent7(db,c,now)).toBeUndefined();
      if(!i)first=c.token;
    }
    const c=claim7(db,now)!;
    expect(intent7(db,c,now)).toBe("capacity");
    return first;
  });
  expect(await tick7()).toBe(false);
  transaction7(db=>{
    const id=String(db.prepare("SELECT op FROM study_v7_attempt WHERE token=?").get(token)?.op);
    stop7(db,get7(db,id));
    expect(intent7(db,claim7(db,now)!,now)).toBe("capacity");
    db.prepare("INSERT INTO study_v7_transport_close VALUES(?,?,?)")
      .run(token,now,JSON.stringify({token,at:now,kind:"dedicated-dispatcher-closed"}));
    expect(intent7(db,claim7(db,now)!,now)).toBeUndefined();
    expect(db.prepare("SELECT status FROM study_v7_attempt WHERE token=?").get(token)?.status).toBe("unknown");
    expect(db.prepare("SELECT count(*) n FROM study_v7_attempt WHERE intent IS NOT NULL").get()?.n).toBe(19);
  });
  expect(fetch).not.toHaveBeenCalled();
});

it("refuses a mixed plan before claim without blocking the next document",()=>{
  const broken=create("quiz");
  const next=begin7(catalog("synthetic-next"),"summary",randomUUID(),now+1);
  transaction7(db=>{
    const op=get7(db,broken),plan=plan7(db,broken,op.plan);
    delete plan.tasks[0].authoring;
    db.prepare("INSERT INTO study_v7_plan VALUES(?,?,NULL,?)").run(broken,digest(plan),JSON.stringify(plan));
    db.prepare("UPDATE study_v7_op SET plan=? WHERE id=?").run(digest(plan),broken);
    expect(claim7(db,now)?.job.op).toBe(next);
    expect(db.prepare("SELECT count(*) n FROM study_v7_attempt WHERE op=?").get(broken)?.n).toBe(0);
  });
});

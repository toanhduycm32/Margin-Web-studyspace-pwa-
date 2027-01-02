import {gradableSlots,sourceWarnings} from "../shared/quiz-display";
import {statSync} from "node:fs";
import {randomUUID,createHash} from "node:crypto";
import {hostname} from "node:os";
import {AppError} from "./errors";
import {qualityModelBody,studyInference,StudyProviderError,type ProviderObservation} from "./autonomous-study-provider";
import {nemotronRequestModel,nemotronResponseModel} from "./nemotron-study-profile";
import {orderedOptions,type Question} from "./autonomous-study-design";
import {scoreStudy} from "./autonomous-study-worker";
import {isolatedInferenceTransport} from "./local-stream";
import {digest} from "./catalog-v7-source";
import {decisionKey,summaryPrefix} from "./catalog-v7-direct";
import {body,sectionParts,type Task} from "./catalog-v7-plan";
import {contextChild,deriveD03,envelope,focusBasis,packet,decode,type Context,type Basis,type Publication} from "./catalog-v7-wire";
import {idle7,writable7,verify7,transaction7,event7,jobs,queue7,source7,get7,plan7,readLegacy,v7Protocol,type Op,type Job,type DB} from "./catalog-v7-store";

const fail=()=>new AppError(409,"Lượt học đã thay đổi hoặc thiếu bằng chứng. Mở lại để đối soát.");
const active=(j:Job)=>["waiting","ready","claimed","intent","paused","partitioned"].includes(j.state);
const unique=<T>(a:T[])=>[...new Set(a)];
const spec=(j:Job)=>JSON.parse(j.spec) as Task;
const context=(j:Job)=>(JSON.parse(j.output??"{}") as Publication).context;
const empty=():Basis=>({facts:[],links:[],missing:[]});
const lease=90_000;
const sha=(s:string)=>createHash("sha256").update(s).digest("hex");
function release(db:DB,op:Op,j:Job,basis:Basis,reason?:string){
  const state=reason?"held":"ready";
  const changed=db.prepare("UPDATE study_v7_task SET basis=?,state=?,issue=?,ready=? WHERE op=? AND id=? AND state='waiting'")
    .run(JSON.stringify(basis),state,reason??null,Date.now(),op.id,j.id);
  if(!changed.changes)return;
  if(reason)db.prepare("UPDATE study_v7_slot SET state='held',issue=? WHERE op=? AND batch=? AND question IS NULL").run(reason,op.id,j.id);
  event7(db,op.id,state,{task:j.id,reason,dependency:digest(basis)});
}
function completeGroups(source:ReturnType<typeof source7>,plan:ReturnType<typeof plan7>,rows:Job[],basis:Basis){
  const roots=plan.tasks.filter(t=>t.lane==="D03"),groups=roots.map(t=>rows.find(j=>j.id===t.id));
  if(!roots.length||unique(roots.map(t=>t.scope)).length!==roots.length||
    digest(roots.map(t=>t.scope))!==digest(source.regions.filter(r=>!r.level).map(r=>r.id))||rows.some(j=>j.lane==="D03"&&(j.state==="unknown"||active(j))))return false;
  if(roots[0].evidenceContract===4&&(basis.requiredLinks!==plan.counts.Q03+plan.counts.Q05||
    rows.some(j=>j.lane==="D03"&&j.state!=="done")))return false;
  const facts=groups.flatMap(j=>j?context(j)?.facts??[]:[]);
  return digest(facts)===digest(basis.facts)&&unique(facts.map(f=>f.id)).length===facts.length&&groups.every((j,i)=>{
    if(!j||j.state!=="done"||j.spec!==JSON.stringify(roots[i]))return false;
    const allowed=new Set(body(source,roots[i].scope).map(b=>b.id)),items=context(j)?.facts;
    return items?.length&&items.every(f=>f.group===roots[i].scope&&f.text.trim()&&f.sources.length&&f.sources.every(id=>allowed.has(id)));
  });
}
function crossContext5(facts:Context["facts"],links:Context["links"],missing:string[],position:number):Basis {
  const lessonIDs=unique(facts.map(fact=>fact.group));
  const rotation=(position % Math.max(1,lessonIDs.length));
  const grouped=[...lessonIDs.slice(rotation),...lessonIDs.slice(0,rotation)];
  const byId=new Map(facts.map(fact=>[fact.id,fact]));
  const rotated=[...links.slice(position%Math.max(1,links.length)),...links.slice(0,position%Math.max(1,links.length))];
  const related=rotated.filter(link=>link.facts.some(id=>grouped.slice(0,2).includes(byId.get(id)?.group??""))).slice(0,6);
  const used=new Set(related.flatMap(link=>link.facts));
  for(const group of grouped.slice(0,4)){
    const candidates=facts.filter(fact=>fact.group===group);
    const start=position%Math.max(1,candidates.length);
    for(const fact of [...candidates.slice(start),...candidates.slice(0,start)].slice(0,5))used.add(fact.id);
  }
  return {facts:facts.filter(fact=>used.has(fact.id)),links:related,missing};
}
const mappedTask=(t:Task)=>t.quizEdition==="standalone-4"&&(t.lane==="Q03"||t.lane==="Q05");
function decisionInput(plan:ReturnType<typeof plan7>,rows:Job[],t:Task,hash:string):Basis{
  const groups=plan.tasks.filter(x=>x.lane==="D03").map(x=>{
    const j=rows.find(r=>r.id===x.id);
    if(!j||j.plan!==hash||j.spec!==JSON.stringify(x)||active(j))throw Error("decision-reading");
    const ctx=j.state==="done"?context(j):undefined;
    if(ctx?.facts.some(f=>f.group!==x.scope))throw Error("decision-reading");
    return {id:x.id,ctx};
  });
  const task=plan.tasks.find(x=>x.lane==="D04"),book=rows.find(j=>j.id===task?.id);
  if(!book||book.plan!==hash||book.spec!==JSON.stringify(task)||book.state!=="done"||!book.basis)
    throw Error("decision-map-unavailable");
  const map=context(book),input=JSON.parse(book.basis) as Basis;
  const facts=groups.flatMap(g=>g.ctx?.facts??[]);
  if(!map||digest(facts)!==digest(input.facts))throw Error("decision-reading-changed");
  // The persisted reservations are independent of completion/claim order.
  const reserved:string[]=[];
  for(const previous of plan.tasks){
    if(previous.id===t.id)break;
    if(!mappedTask(previous))continue;
    const j=rows.find(row=>row.id===previous.id);
    if(!j||j.plan!==hash||j.spec!==JSON.stringify(previous)||j.state==="waiting")throw Error("decision-order");
    const focus:Basis["focus"]=j.basis?JSON.parse(j.basis).focus:undefined;
    if(focus)for(const id of previous.ids)reserved.push(decisionKey(focus[id]));
  }
  const missing=unique([...input.missing,...map.missing,...groups.flatMap(({ctx,id})=>ctx?
    [...ctx.missing,...(ctx.gaps.length?[id+" gaps "+ctx.gaps.length]:[]),
      ...(ctx.disputed??[]).map(p=>id+" disputed "+p)]:[id])]);
  return {facts,links:map.links,missing,reserved};
}

function advance(db:DB,op:Op){
  if(op.stopped)return;
  const rows=jobs(db,op.id),groups=rows.filter(j=>j.lane==="D03"&&!spec(j).range);
  for(const g of groups)if(g.state==="partitioned")collectParts(db,op,rows,g);
  const child=rows.find(j=>j.id===contextChild);
  const whole=child??rows.findLast(j=>j.lane==="D04");
  const facts=groups.flatMap(j=>context(j)?.facts??[]);
  const missing=groups.flatMap(j=>{
    const ctx=context(j);
    return ctx?[...ctx.missing,...(ctx.gaps.length?[j.id+" gaps "+ctx.gaps.length]:[])]:[j.id];
  });
  const map=whole?context(whole):undefined;
  const links=map?.links??[];
  const plan=plan7(db,op.id,op.plan),counts=plan.counts;
  if(plan.quizEdition==="standalone-4"&&!child&&(!whole||!active(whole))){
    const waiting=plan.tasks.filter(mappedTask).filter(t=>rows.some(j=>j.id===t.id&&j.state==="waiting"));
    const source=waiting.length?source7(db,op):undefined;
    for(const t of waiting){
      const j=rows.find(r=>r.id===t.id)!;
      let basis=empty(),reason:string|undefined;
      try{
        basis=decisionInput(plan,rows,t,op.plan);
        basis=packet(source!,t,basis,op.source).map.basis;
      }catch(error){
        const why=error instanceof Error?error.message:"";
        reason=(/^(decision-|wire-)/.test(why)?why:"decision-invalid")+" / unsent "+t.ids.join(",");
      }
      release(db,op,j,basis,reason);
      j.state=reason?"held":"ready";
      j.basis=JSON.stringify(basis);
    }
  }
  const offset=new Map<string,number>();
  let crossPosition=0;
  for(const j of rows){
    const t=spec(j),start=offset.get(j.lane)??0;
    const position=j.lane==="Q03"||j.lane==="Q05"?crossPosition++:0;
    if(!t.revision)offset.set(j.lane,start+t.ids.length);
    // A continuation has no automatic dependency release. Main verifies each held consumer separately.
    if(child||j.state!=="waiting"||mappedTask(t))continue;
    if(j.lane==="Summary"&&t.scope){
      const g=groups.find(x=>x.id===t.deps[0]);
      if(!g||active(g))continue;
      const ctx=context(g);
      release(db,op,j,{...empty(),facts:ctx?.facts??[],missing:ctx?.missing??[]},ctx?.facts.length?undefined:"missing-group");
    }else if(j.lane==="D04"){
      if(groups.some(active))continue;
      if(t.evidenceContract===5){
        const reads=t.quizEdition==="standalone-4"?groups.flatMap(g=>g.state==="done"?context(g)?.facts??[]:[]):facts;
        release(db,op,j,{...empty(),facts:reads,missing,...(t.quizEdition==="standalone-4"?
          {requiredLinks:counts.Q03+counts.Q05}:{})},reads.length?undefined:"missing-group-basis");
        continue;
      }
      const requiredLinks=t.evidenceContract===2||t.evidenceContract===4?counts.Q03+counts.Q05:Math.max(counts.Q03,counts.Q05);
      const basis={facts,links:[],missing,requiredLinks};
      release(db,op,j,basis,completeGroups(source7(db,op),plan7(db,op.id,op.plan),rows,basis)?undefined:"missing-group-basis");
    }else{
      // Only the first batch of a multi-batch role may work from a
      // pinned partial set. Reserve the other IDs for the whole-book map.
      if(t.authoring==="og1"&&(j.lane==="Q03"||j.lane==="Q05")&&whole&&active(whole)&&
        start===0&&counts[j.lane]>t.ids.length&&unique(facts.map(f=>f.group)).length>=2){
        release(db,op,j,{facts,links:[],early:true,missing:[...missing,"D04-pending"]});
        continue;
      }
      if(!whole||active(whole))continue;
      if(t.evidenceContract===5){
        const basis=t.authoring==="og1"?{facts,links,missing:unique([...missing,...(map?.missing??["D04-unavailable"])])}:
          j.lane==="Summary"?{...empty(),facts,links,missing}:crossContext5(facts,links,missing,position);
        const enough=j.lane==="Summary"?(whole.state==="done"||!!t.authoring&&!!map)&&basis.facts.length>0:
          unique(basis.facts.map(fact=>fact.group)).length>=2;
        release(db,op,j,basis,enough?undefined:"missing-group-basis");
        continue;
      }
      if(j.lane==="Summary"){
        const contract=spec(whole).evidenceContract;
        const incomplete=(contract===2||contract===4)&&links.length<counts.Q03+counts.Q05;
        release(db,op,j,{facts,links,missing},whole.state==="done"&&facts.length&&!incomplete?undefined:"missing-map");
      }else if(t.evidenceContract){
        const offset=start+(t.lane==="Q05"?counts.Q03:0);
        const basis=focusBasis(t,{facts,links:[],missing},map?.linkSlots??{},offset);
        release(db,op,j,basis,basis.links.length?undefined:"missing-distinct-focus");
      }else{
        const focus=links.slice(start,start+t.ids.length);
        const refs=new Set(focus.flatMap(l=>l.facts));
        const basis={facts:facts.filter(f=>refs.has(f.id)),links:focus,overview:links,missing};
        release(db,op,j,basis,focus.length===t.ids.length?undefined:"missing-distinct-focus");
      }
    }
  }
  const current=jobs(db,op.id);
  if(!current.some(active)&&!op.finished){
    db.prepare("UPDATE study_v7_op SET finished=? WHERE id=?").run(Date.now(),op.id);
    event7(db,op.id,"terminal",{held:current.filter(j=>j.state!=="done").map(j=>j.id)});
  }
}

export function recover7(db:DB,now:number){
  const expired=db.prepare("SELECT * FROM study_v7_task WHERE state IN ('claimed','intent') AND lease<=?").all(now) as Job[];
  for(const j of expired){
    const state=j.state==="intent"?"unknown":"ready";
    db.prepare("UPDATE study_v7_task SET state=?,issue='lease-expired' WHERE token=?").run(state,j.token);
    db.prepare("UPDATE study_v7_attempt SET status=?,ended=? WHERE token=?").run(state==="unknown"?state:"unsent",state==="unknown"?null:now,j.token);
    if(state==="unknown")db.prepare("UPDATE study_v7_slot SET state='held',issue='unknown' WHERE op=? AND batch=? AND question IS NULL AND state!='published'").run(j.op,j.id);
    event7(db,j.op,"lease",{task:j.id,state,token:j.token});
    advance(db,get7(db,j.op));
  }
}
const lanes=["D03","Q01","Q02","Q04","Q03","Q05"];
function select(db:DB,op:Op,now:number){
  const rows=jobs(db,op.id),ready=rows.filter(j=>j.state==="ready"&&j.ready!<=now);
  const lessons=singleEvent(db,op.id,lessonKind) as LessonRelease|undefined;
  if(lessons){
    return ready.find(j=>j.lane==="Summary"&&lessonTask(spec(j))&&Object.hasOwn(lessons.issued,j.id));
  }
  if(rows.some(j=>j.id===contextChild)&&!singleEvent(db,op.id,releasedKind))return ready.find(j=>j.id===contextChild);
  const summary=ready.find(j=>j.lane==="Summary");
  const working=rows.some(j=>j.lane==="Summary"&&["claimed","intent"].includes(j.state));
  const book=ready.find(j=>j.lane==="D04");
  if(book)return book;
  if(!working&&summary&&op.turn%9===8)return summary;
  const quiz=ready.filter(j=>j.lane!=="Summary");
  if(!quiz.length)return summary;
  const priority=(j:Job)=>(lanes.indexOf(j.lane)-op.turn%lanes.length+lanes.length)%lanes.length;
  return quiz.sort((a,b)=>priority(a)-priority(b)||Math.floor((now-b.ready!)/120000)-Math.floor((now-a.ready!)/120000)||
    spec(b).size-spec(a).size)[0];
}
type Claim={job:Job;token:string;fence:number;packet:ReturnType<typeof packet>;
  responseModel:typeof nemotronRequestModel|typeof nemotronResponseModel};
const providerIdentityHold = "provider-identity-hold";
const compactSummaryChild = "Summary-book-compact";
function unsentBook(db:DB,op:Op) {
  const plan=plan7(db,op.id,op.plan),source=source7(db,op);
  const task=plan.tasks.find(t=>t.id==="Summary-book"&&t.evidenceContract===5&&!t.compactBook);
  const j=jobs(db,op.id).find(row=>row.id==="Summary-book");
  if(!task||!j?.token||!j.basis||j.state!=="held"||j.issue!=="input-overflow"||
    j.plan!==op.plan||j.spec!==JSON.stringify(task))return;
  const basis=JSON.parse(j.basis) as Basis;
  const stamps=db.prepare(`SELECT a.token,a.status,a.intent,a.ack,a.ended,a.input,w.payload,w.binding
    FROM study_v7_attempt a JOIN study_v7_wire w USING(token) WHERE a.op=? AND a.task=?`).all(op.id,j.id);
  const a=stamps[0],wire=packet(source,task,basis,op.source);
  if(stamps.length!==1||a.token!==j.token||a.status!=="unsent"||a.intent!==null||a.ack!==null||!a.ended||
    a.input!==wire.hash||a.payload!==wire.serialized||a.binding!==JSON.stringify(wire.map)||
    inputBudget(wire.serialized).reason!=="input-overflow"||
    !db.prepare(`SELECT 1 FROM study_v7_event WHERE op=? AND kind='before-send'
      AND json_extract(detail,'$.token')=? AND json_extract(detail,'$.reason')='input-overflow'`).get(op.id,j.token))return;
  return {source,basis,from:j.token,task:{...task,id:compactSummaryChild,deps:[],compactBook:true as const}};
}
function bound(db:DB,op:Op,j:Job){
  const plan=plan7(db,op.id,j.plan),t=spec(j),source=source7(db,op);
  if(source.identity.connectedAt)verify7(db,op.owner,source.identity.connectedAt);
  if(plan.source!==op.source||t.id!==j.id||t.lane!==j.lane||t.authoring!==plan.authoring||t.kind!==plan.kind||
    t.quizEdition!==(t.ids.length||plan.quizEdition==="standalone-4"?plan.quizEdition:undefined)||
    plan.authoring&&(plan.kind!==op.kind||j.plan!==op.plan||t.evidenceContract!==5))throw fail();
  const basis:Basis=j.basis?JSON.parse(j.basis):empty();
  if(t.id===contextChild)return sealedChild(db,op,j);
  if(t.lane==="D04"&&t.evidenceContract!==5&&!completeGroups(source,plan,jobs(db,op.id),basis))throw fail();
  if(t.lane==="D04"&&t.evidenceContract===5){
    const rows=jobs(db,op.id).filter(row=>row.lane==="D03"&&!spec(row).range);
    const current=t.quizEdition==="standalone-4";
    if(current&&(basis.requiredLinks!==plan.counts.Q03+plan.counts.Q05||rows.some(row=>
      row.plan!==op.plan||!plan.tasks.some(x=>x.id===row.id&&JSON.stringify(x)===row.spec))))throw fail();
    if(rows.some(active)||digest(basis.facts)!==digest(rows.flatMap(row=>current&&row.state!=="done"?[]:context(row)?.facts??[])))throw fail();
  }
  if(mappedTask(t)){
    const expected=decisionInput(plan,jobs(db,op.id),t,op.plan);
    if(!basis.focus||digest({...basis,focus:undefined})!==digest(expected))throw fail();
  }else if(t.authoring==="og1"&&(t.lane==="Q03"||t.lane==="Q05")){
    const rows=jobs(db,op.id);
    const known=new Map(rows.filter(row=>row.lane==="D03"&&!spec(row).range)
      .flatMap(row=>context(row)?.facts??[]).map(f=>[f.id,digest(f)]));
    const book=rows.find(row=>row.lane==="D04");
    if(basis.facts.some(f=>known.get(f.id)!==digest(f))||
      unique(basis.facts.map(f=>f.group)).length<2||
      (basis.early?basis.links.length:
        digest(basis.links)!==digest(book&&context(book)?.links||[])))throw fail();
  }
  if(t.evidenceContract===4&&(t.lane==="Q03"||t.lane==="Q05")){
    // Reconstruct the original K positions at claim, intent and publication, even with holes.
    const rows=jobs(db,op.id),book=rows.find(row=>row.id==="D04");
    if(!book?.basis||book.state!=="done"||book.plan!==j.plan||!book.output)throw fail();
    const base=JSON.parse(book.basis) as Basis;
    const start=plan.tasks.filter(task=>task.lane===t.lane).flatMap(task=>task.ids).indexOf(t.ids[0]);
    const offset=start+(t.lane==="Q05"?plan.counts.Q03:0);
    if(start<0||digest(basis)!==digest(focusBasis(t,{facts:base.facts,links:[],missing:base.missing},
      context(book)?.linkSlots??{},offset)))throw fail();
  }
  if(t.id===compactSummaryChild){
    const old=unsentBook(db,op);
    if(!old||digest(old.task)!==digest(t)||digest(old.basis)!==digest(basis))throw fail();
  }else if(t.range){
    const parent=plan.tasks.find(x=>x.id===t.range!.parent);
    if(!parent||!sectionParts(source,parent).some(child=>digest(child)===digest(t))||
      !db.prepare("SELECT 1 FROM study_v7_task WHERE op=? AND id=? AND plan=? AND state='partitioned' AND spec=?")
        .get(op.id,parent.id,j.plan,JSON.stringify(parent)))throw fail();
  }else if(t.revision||t.id.endsWith("-supplement")){
    const original=plan.tasks.find(x=>x.id+(t.revision?"-repair":"-supplement")===t.id);
    const parent=jobs(db,op.id).find(r=>r.id===original?.id);
    if(!original||!parent?.output||parent.state!=="done"||parent.plan!==j.plan)throw fail();
    const output=JSON.parse(parent.output) as Publication;
    if(t.revision){
      const prior=repairRows(original,output);
      if(digest(t)!==digest({...original,id:t.id,deps:[],ids:Object.keys(prior),revision:1})||
        digest(basis)!==digest({...empty(),prior}))throw fail();
    }else if(original.lane!=="D04"||!output.context?.needs||digest(t)!==digest({...original,id:t.id,deps:[]})||
      digest(basis)!==digest({...JSON.parse(parent.basis!),needs:output.context.needs}))throw fail();
  }else if(!plan.tasks.some(task=>digest(task)===digest(t)))throw fail();
  for(const id of t.ids){
    if(!db.prepare("SELECT 1 FROM study_v7_slot WHERE op=? AND id=? AND role=? AND revision=? AND question IS NULL")
      .get(op.id,id,t.lane,t.revision))throw fail();
  }
  const wire=packet(source,t,basis,op.source);
  const admission=singleEvent(db,op.id,admittedKind);
  const lessons=singleEvent(db,op.id,lessonKind) as LessonRelease|undefined;
  if(lessons)boundLesson(db,op,j,wire,lessons);
  else if(admission){
    const release=singleEvent(db,op.id,releasedKind);
    const child=jobs(db,op.id).find(r=>r.id===contextChild);
    if(!release||release.seal!==admission.seal||!child?.output||release.approval.output!==sha(child.output)||
      op.fence!==admission.fence||release.issued[j.id]!==wire.hash)throw fail();
  }
  const previous=db.prepare("SELECT input FROM study_v7_attempt WHERE op=? AND task=? ORDER BY rowid LIMIT 1").get(op.id,j.id);
  if(previous&&previous.input!==wire.hash)throw fail();
  return wire;
}
export function claim7(db:DB,now=Date.now()):Claim|undefined{
  recover7(db,now);
  const ops=db.prepare("SELECT * FROM study_v7_op WHERE stopped=0 AND finished IS NULL ORDER BY last,created").all() as Op[];
  for(const op of ops){
    if(singleEvent(db,op.id,providerIdentityHold))continue;
    // Unmarked plans are historical. Recovery can still project their original wire.
    try{
      const plan=plan7(db,op.id,op.plan);
      if(!plan.authoring)continue;
      if(plan.source!==op.source||plan.kind!==op.kind)throw fail();
    }catch(error){
      if((error as NodeJS.ErrnoException)?.code==="ERR_SQLITE_ERROR")throw error;
      if(!singleEvent(db,op.id,"plan-unverified"))event7(db,op.id,"plan-unverified",{hash:op.plan});
      continue;
    }
    advance(db,op);
    const job=select(db,op,now);
    if(!job)continue;
    const token=randomUUID();
    let wire;
    try{
      if(job.plan!==op.plan)throw fail();
      wire=bound(db,op,job);
    }catch(err){
      if((err as NodeJS.ErrnoException)?.code==="ERR_SQLITE_ERROR")throw err;
      const reason=err instanceof Error&&["wire-empty","wire-incomplete-scope"].includes(err.message)?err.message:"binding-unverified";
      db.prepare("UPDATE study_v7_task SET state='held',issue=? WHERE op=? AND id=?").run(reason,op.id,job.id);
      db.prepare("UPDATE study_v7_slot SET state='held',issue=? WHERE op=? AND batch=? AND state='assigned'").run(reason,op.id,job.id);
      event7(db,op.id,"held",{task:job.id,reason});
      advance(db,op);
      continue;
    }
    if(!db.prepare("UPDATE study_v7_task SET state='claimed',token=?,lease=?,issue=NULL WHERE op=? AND id=? AND state='ready'")
      .run(token,now+lease,op.id,job.id).changes)throw fail();
    db.prepare("UPDATE study_v7_control SET turn=turn+1").run();
    db.prepare("UPDATE study_v7_op SET last=(SELECT turn FROM study_v7_control),turn=turn+1 WHERE id=?").run(op.id);
    db.prepare("INSERT INTO study_v7_attempt(token,op,task,fence,plan,input,claimed,status) VALUES(?,?,?,?,?,?,?,'claimed')")
      .run(token,op.id,job.id,op.fence,job.plan,wire.hash,now);
    db.prepare("INSERT INTO study_v7_wire VALUES(?,?,?,?)").run(token,JSON.stringify(wire.map),wire.serialized,Buffer.byteLength(wire.serialized));
    event7(db,op.id,"claim",{task:job.id,token,wire:wire.hash,body:sha(wire.serialized),budget:inputBudget(wire.serialized,wire.map.task),wait:now-job.ready!});
    const responseModel=plan7(db,op.id,job.plan).responseModel??nemotronResponseModel;
    return {job,token,fence:op.fence,packet:wire,responseModel};
  }
}
function pinned(db:DB,c:Claim,state:string,now=Date.now()){
  const op=get7(db,c.job.op);
  const j=db.prepare("SELECT * FROM study_v7_task WHERE op=? AND id=? AND state=? AND token=? AND lease>?")
    .get(op.id,c.job.id,state,c.token,now) as Job|undefined;
  if(!j||op.stopped||op.fence!==c.fence||j.plan!==c.job.plan||j.spec!==c.job.spec||j.basis!==c.job.basis||
    c.responseModel!==(plan7(db,op.id,j.plan).responseModel??nemotronResponseModel)||
    !db.prepare("SELECT 1 FROM study_v7_attempt a JOIN study_v7_wire w USING(token) WHERE a.token=? AND input=? AND a.status=? AND a.fence=? AND a.plan=? AND binding=? AND payload=?")
    .get(c.token,c.packet.hash,state,c.fence,j.plan,JSON.stringify(c.packet.map),c.packet.serialized))throw fail();
  return {op,j};
}

const maximum=(key:string,max:number,defaultValue=max)=>{
  const raw=process.env[key],n=raw?Number(raw):defaultValue;
  if(!Number.isSafeInteger(n)||n<1)throw fail();
  return Math.min(n,max);
};
// Frozen text-only Nemotron 3.5 Super VL contract ae1368329b1fc76b71534c5d04b87b35d9cc6e15.
// Split then ByteLevel has no prefix space or normalizer. BPE merges cannot
// increase the byte alphabet count. JSON bytes overbound both content strings.
// Reserve room for the fixed two-message template and generation separately.
// This is an input admission bound, never a token count or generation limit.
export const context7={window:262000,template:8192,generation:65536} as const;
export function inputBudget(serialized:string,task?:Task){
  const bytes=Buffer.byteLength(serialized);
  const upper=bytes+context7.template;
  const shape=()=>{
    try{
      const value=JSON.parse(serialized);
      if(typeof value?.messages?.[1]?.content!=="string")return false;
      return JSON.stringify(qualityModelBody("nemotron",value.messages[1].content,task))===serialized&&
        value.model===nemotronRequestModel&&value.reasoning_effort==="high"&&value.messages.length===2&&
        value.messages[0].role==="system"&&value.messages[1].role==="user";
    }catch{return false}
  };
  const reason=!shape()?"unsupported-template":upper+context7.generation>context7.window?"input-overflow":undefined;
  return {bytes,upper,...context7,reason};
}

function partition(db:DB,op:Op,job:Job,reason:string){
  const parent=spec(job);
  const parts=sectionParts(source7(db,op),parent);
  if(!parts.length)return false;
  for(const part of parts)queue7(db,job.op,job.plan,part);
  db.prepare("UPDATE study_v7_task SET state='partitioned',issue=? WHERE op=? AND id=?").run(reason,op.id,job.id);
  event7(db,op.id,"section-split",{parent:job.id,reason,parts:parts.map(p=>({id:p.id,range:p.range}))});
  return true;
}
function collectParts(db:DB,op:Op,rows:Job[],parent:Job){
  const parts=rows.filter(j=>spec(j).range?.parent===parent.id);
  if(!parts.length||parts.some(active))return;
  const expected=sectionParts(source7(db,op),spec(parent));
  if(digest(parts.map(spec))!==digest(expected))throw fail();
  const children=parts.flatMap(j=>context(j)??[]);
  const combined:Context={facts:children.flatMap(c=>c.facts),links:[],read:children.flatMap(c=>c.read),
    used:children.flatMap(c=>c.used),gaps:children.flatMap(c=>c.gaps),
    ...(spec(parent).authoring?{disputed:children.flatMap(c=>c.disputed??[])}:{}),
    missing:parts.flatMap(j=>context(j)?.missing??[j.id])};
  parent.state=combined.facts.length?"done":"held";
  parent.issue=combined.missing.length?"incomplete-sections":null;
  parent.output=JSON.stringify({context:combined});
  db.prepare("UPDATE study_v7_task SET state=?,issue=?,output=? WHERE op=? AND id=? AND state='partitioned'")
    .run(parent.state,parent.issue,parent.output,op.id,parent.id);
  event7(db,op.id,"collect",{parent:parent.id,sections:parts.length,missing:combined.missing});
}

function previous(owner:string,now:number,floor:number){
  return readLegacy(db=>{
    db.exec("BEGIN"); // One legacy snapshot until the read-only connection closes.
    const has=(name:string)=>!!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name);
    const usage={day:0,user:0,rolling:0,cooldown:0,rpm:40,retained:0,unknown:false};
    if(has("quota")){
      const day=new Date(now).toISOString().slice(0,10);
      const row=db.prepare("SELECT count(*) AS n,sum(owner=?) AS u FROM quota WHERE day=?").get(owner,day)!;
      usage.day=Number(row.n);usage.user=Number(row.u);
      usage.unknown=!!db.prepare("SELECT 1 FROM quota WHERE confirmed<>1").get();
    }
    if(has("seats"))usage.unknown ||= !!db.prepare("SELECT 1 FROM seats").get();
    if(has("provider"))usage.cooldown=Number(db.prepare("SELECT max(cooldown) AS t FROM provider").get()?.t??0);
    if(has("study_v3_task")!==has("study_v3_attempt"))return {...usage,unknown:true};
    if(has("study_v3_attempt")){
      const limits=db.prepare("SELECT * FROM study_v3_limits WHERE id=1").get()!;
      usage.cooldown=Math.max(usage.cooldown,Number(limits.cooldown));usage.rpm=Number(limits.upstream??40);
      usage.unknown ||= !!db.prepare("SELECT 1 FROM study_v3_task WHERE state IN ('sent','claimed') LIMIT 1").get();
      usage.unknown ||= !!db.prepare(`SELECT 1 FROM study_v3_attempt WHERE sent IS NOT NULL AND
        (typeof(sent)!='integer' OR sent<=0 OR typeof(finished)!='integer' OR finished<sent OR finished>?) LIMIT 1`).get(now);
      // A locally ended request can still have an unknown outcome. Reserve its
      // seat only with a unique exact receipt. Never change or replay the row.
      const carried=db.prepare(`SELECT count(*) AS total,count(DISTINCT t.token) AS tokens,count(a.sent) AS sent
        FROM study_v3_task t LEFT JOIN study_v3_attempt a
        ON a.op=t.op AND a.task=t.id AND a.token=t.token AND length(trim(t.token))>0
        AND length(trim(t.op))>0 AND length(trim(t.id))>0
        AND EXISTS (SELECT 1 FROM study_v3_op o WHERE o.id=t.op AND length(trim(o.owner))>0)
        AND NOT EXISTS (SELECT 1 FROM study_v3_task other WHERE other.token=t.token AND other.rowid<>t.rowid)
        WHERE t.state='unknown'`).get()!;
      if(carried.total!==carried.tokens||carried.total!==carried.sent)usage.unknown=true;
      else usage.retained=Number(carried.tokens);
      const row=db.prepare("SELECT count(*) AS n,sum(o.owner=?) AS u FROM study_v3_attempt a JOIN study_v3_op o ON o.id=a.op WHERE a.sent>=?").get(owner,floor)!;
      usage.day+=Number(row.n);usage.user+=Number(row.u);
      usage.rolling=Number(db.prepare("SELECT count(*) n FROM study_v3_attempt WHERE sent IS NOT NULL AND (finished IS NULL OR finished>?)").get(now-60000)!.n);
    }
    return usage;
  });
}
const localHost=hostname();
const localInUse="a.ended IS NULL AND NOT EXISTS (SELECT 1 FROM study_v7_transport_close c WHERE c.token=a.token)";
function recordTransportClosure(db:DB,token:string,at:number,evidence:string) {
  return db.prepare("INSERT OR IGNORE INTO study_v7_transport_close VALUES(?,?,?)").run(token,at,evidence).changes;
}
// The predecessor wrote a late receipt only when its handler returned after
// the old writer had been fenced. A stop, elapsed lease, or 200 alone cannot
// retire a local execution slot.
function reconcileTransport(db:DB,now:number) {
  const stopped=db.prepare(`SELECT a.token,a.op,r.at,r.hash,o.fence FROM study_v7_attempt a
    JOIN study_v7_op o ON o.id=a.op JOIN study_v7_task t ON t.op=a.op AND t.token=a.token AND t.id=a.task
    JOIN study_v7_receipt r ON r.token=a.token AND r.late=1
    WHERE a.intent IS NOT NULL AND a.ack IS NOT NULL AND a.status='unknown' AND ${localInUse}
      AND o.stopped=1 AND o.fence>a.fence AND t.state='unknown' AND r.at>=a.ack
      AND EXISTS (SELECT 1 FROM study_v7_event e WHERE e.op=a.op AND e.kind='fetch'
        AND json_extract(e.detail,'$.token')=a.token)
      AND EXISTS (SELECT 1 FROM study_v7_event e WHERE e.op=a.op AND e.kind='late'
        AND json_extract(e.detail,'$.token')=a.token AND e.at>=r.at)
      AND EXISTS (SELECT 1 FROM study_v7_event e WHERE e.op=a.op AND e.kind='stop' AND e.at>=a.ack AND e.at<=r.at)`)
    .all() as {token:string;op:string;at:number;hash:string;fence:number}[];
  for(const row of stopped){
    const proof={token:row.token,kind:"fenced-return",at:row.at,receipt:row.hash,fence:row.fence};
    recordTransportClosure(db,row.token,now,JSON.stringify(proof));
  }
  const departed=db.prepare(`SELECT a.token,a.op,w.pid FROM study_v7_attempt a
    JOIN study_v7_transport_owner w ON w.token=a.token
    WHERE w.host=? AND a.status='unknown' AND a.intent IS NOT NULL AND ${localInUse}`)
    .all(localHost) as {token:string;op:string;pid:number}[];
  for(const row of departed){
    try{process.kill(row.pid,0);}
    catch(error){
      if((error as NodeJS.ErrnoException).code!=="ESRCH")continue;
      const proof={token:row.token,kind:"local-worker-exited",at:now,pid:row.pid};
      if(recordTransportClosure(db,row.token,now,JSON.stringify(proof)))event7(db,row.op,"transport-closed",proof);
    }
  }
}
// A closure bounds the latest possible start. It says nothing about the
// provider outcome. An intent alone has no safe expiry, even after a restart.
function admission(db:DB,now:number,old:ReturnType<typeof previous>){
  const row=db.prepare(`WITH starts AS (
    SELECT a.ended,
      CASE WHEN typeof(a.ack)='integer' AND a.ack BETWEEN a.intent AND ? THEN a.ack END AS ackAt,
      CASE WHEN typeof(c.at)='integer' AND c.at BETWEEN a.intent AND ? AND json_valid(c.evidence)
        THEN CASE WHEN json_extract(c.evidence,'$.token')=a.token AND (
          (json_extract(c.evidence,'$.at')=c.at AND (
            json_extract(c.evidence,'$.kind')='dedicated-dispatcher-closed' OR
            (json_extract(c.evidence,'$.kind')='local-worker-exited' AND EXISTS (
              SELECT 1 FROM study_v7_transport_owner w WHERE w.token=a.token AND w.pid=json_extract(c.evidence,'$.pid')))))
          OR (json_extract(c.evidence,'$.kind')='fenced-return' AND EXISTS (
            SELECT 1 FROM study_v7_receipt r WHERE r.token=a.token AND r.late=1 AND r.at BETWEEN a.intent AND c.at
              AND r.at=json_extract(c.evidence,'$.at') AND r.hash=json_extract(c.evidence,'$.receipt')))
        ) THEN c.at END END AS closedAt
    FROM study_v7_attempt a LEFT JOIN study_v7_transport_close c ON c.token=a.token
    WHERE a.intent IS NOT NULL)
    SELECT count(*) FILTER (WHERE ended IS NULL AND closedAt IS NULL) AS occupied,
      count(*) FILTER (WHERE coalesce(ackAt,closedAt) IS NULL OR coalesce(ackAt,closedAt)>?) AS rolling,
      count(*) FILTER (WHERE ackAt IS NULL AND closedAt IS NULL) AS unconfirmed
    FROM starts`).get(now,now,now-60000)!;
  const state=db.prepare("SELECT cooldown,rpm,last FROM study_v7_control").get()!;
  const active=Number(row.occupied),legacyRetained=old?.retained??0;
  const rolling=Number(row.rolling)+(old?.rolling??0),unconfirmed=Number(row.unconfirmed);
  const rpm=Math.min(maximum("MARGIN_STUDY_RPM",40),Number(state.rpm),old?.rpm??40);
  const ceiling=maximum("MARGIN_STUDY_CONCURRENCY",18,9),cooldown=Math.max(Number(state.cooldown),old?.cooldown??0);
  const reason=old?.unknown||Number(state.last)>now?"handover-unresolved":now<cooldown?"cooldown":
    active+legacyRetained>=ceiling?"concurrency":rolling>=rpm?(unconfirmed>=rpm?"unconfirmed-starts":"rolling"):null;
  const message=reason&&({
    "handover-unresolved":"Đang đối soát hạn mức trước khi chuyển lượt.",
    cooldown:"Nhà cung cấp yêu cầu chờ trước lần gửi tiếp theo.",
    concurrency:"Đang chờ kết nối cũ đóng để có suất trống.",
    "unconfirmed-starts":"Thiếu xác nhận gửi và bằng chứng đóng kết nối. Cần đối soát.",
    rolling:"Đang chờ đủ hạn mức trong cửa sổ 60 giây."
  })[reason];
  return {active,legacyRetained,rolling,unconfirmed,rpm,ceiling,cooldown,reason,message};
}
export function intent7(db:DB,c:Claim,now=Date.now()){
  const {op,j}=pinned(db,c,"claimed",now);
  writable7(db,op,op.kind);
  if(j.plan!==op.plan)throw fail();
  if(singleEvent(db,op.id,providerIdentityHold))return providerIdentityHold;
  if(bound(db,op,j).hash!==c.packet.hash)throw fail();
  if(j.id===contextChild&&db.prepare("SELECT 1 FROM study_v7_attempt WHERE op=? AND task=? AND intent IS NOT NULL").get(op.id,j.id))throw fail();
  const limit=inputBudget(c.packet.serialized,spec(j)).reason;
  if(limit)return limit;
  const floor=Date.parse(new Date(now).toISOString().slice(0,10)+"T00:00:00Z");
  const old=previous(op.owner,now,floor);
  const {active,legacyRetained,rolling,rpm,reason,unconfirmed}=admission(db,now,old);
  const count=(clause:string,...args:(string|number)[])=>Number(db.prepare("SELECT count(*) n FROM study_v7_attempt a JOIN study_v7_op o ON a.op=o.id WHERE intent IS NOT NULL AND "+clause).get(...args)!.n);
  if(reason==="handover-unresolved")return reason;
  const seats={legacyRetained,legacyRolling:old?.rolling??0,legacyDay:old?.day??0,unconfirmed};
  if(reason){
    event7(db,op.id,"capacity",{token:c.token,currentActive:active,active:active+legacyRetained,...seats,rolling,rpm,reason});
    return "capacity";
  }
  const daily=maximum("AI_DAILY_CALL_LIMIT",1000,200);
  if(count("a.op=?",op.id)>=maximum("MARGIN_STUDY_RUN_CALLS",320)||
    count("intent>=?",floor)+(old?.day??0)>=daily||
    count("intent>=? AND owner=?",floor,op.owner)+(old?.user??0)>=daily)return "quota";
  db.prepare("UPDATE study_v7_control SET last=?").run(now);
  db.prepare("UPDATE study_v7_task SET state='intent',tries=tries+1,lease=? WHERE token=?").run(now+lease,c.token);
  db.prepare("UPDATE study_v7_attempt SET intent=?,status='intent' WHERE token=?").run(now,c.token);
  if(spec(j).evidenceContract===5)db.prepare("INSERT INTO study_v7_transport_owner VALUES(?,?,?)").run(c.token,localHost,process.pid);
  event7(db,op.id,"intent",{token:c.token,kind:op.kind,authoring:spec(j).authoring,quizEdition:spec(j).quizEdition,task:j.id,lane:j.lane,ids:spec(j).ids,
    wire:c.packet.hash,source:op.source,plan:j.plan,outputGate:spec(j).ids.length?spec(j).authoring:undefined,
    coverage:c.packet.map.coverage,passages:c.packet.map.addresses.length,facts:c.packet.map.facts.length,
    missing:c.packet.map.basis.missing,model:nemotronRequestModel,promptHash:sha(c.packet.prompt),bytes:Buffer.byteLength(c.packet.serialized),currentActive:active+1,active:active+1+legacyRetained,...seats,rolling:rolling+1,rpm});
}

export function defer7(db:DB,c:Claim,reason:string){
  const {op}=pinned(db,c,"claimed");
  if(reason==="input-overflow"||reason==="unsupported-template"||((c.job.id===contextChild||singleEvent(db,op.id,lessonKind))&&reason!=="capacity")){
    db.prepare("UPDATE study_v7_attempt SET status='unsent',ended=? WHERE token=?").run(Date.now(),c.token);
    if(reason!=="input-overflow"||!partition(db,op,c.job,reason)){
      db.prepare("UPDATE study_v7_task SET state='held',issue=? WHERE token=?").run(reason,c.token);
      db.prepare("UPDATE study_v7_slot SET state='held',issue=? WHERE op=? AND batch=? AND question IS NULL").run(reason,op.id,c.job.id);
    }
    event7(db,op.id,"before-send",{token:c.token,reason});
    advance(db,op);return;
  }
  const waiting=reason==="capacity";
  db.prepare("UPDATE study_v7_task SET state=?,ready=?,issue=? WHERE token=?")
    .run(waiting?"ready":"paused",Date.now()+2000,reason,c.token);
  db.prepare("UPDATE study_v7_attempt SET status='unsent',ended=? WHERE token=?").run(Date.now(),c.token);
  event7(db,op.id,"before-send",{token:c.token,reason});
}
export function resume7(db:DB,op:Op){
  idle7(db,op.owner,op.doc,op.revision,op.id);
  writable7(db,op,op.kind);
  if(op.stopped||singleEvent(db,op.id,admittedKind)&&!singleEvent(db,op.id,releasedKind))throw fail();
  if(op.finished&&!jobs(db,op.id).some(task=>task.id===compactSummaryChild)){
    const book=unsentBook(db,op);
    if(book){
      const payload=packet(book.source,book.task,book.basis,op.source);
      if(inputBudget(payload.serialized).reason)throw fail();
      queue7(db,op.id,op.plan,book.task,book.basis);
      db.prepare("UPDATE study_v7_op SET finished=NULL WHERE id=?").run(op.id);
      event7(db,op.id,"resume-unsent-summary",{original:book.from,task:book.task.id,wire:payload.hash});
      return;
    }
  }
  if(db.prepare("UPDATE study_v7_task SET state='ready',ready=?,issue=NULL WHERE op=? AND state='paused'").run(Date.now(),op.id).changes){
    db.prepare("UPDATE study_v7_op SET finished=NULL WHERE id=?").run(op.id);
    event7(db,op.id,"resume",{});
  }
}
function repairRows(t:Task,output:Publication){
  if(!t.scope||!t.ids.length||t.revision)return {};
  return Object.fromEntries((output.rows??[]).filter(r=>r.problem==="boolean-format"&&r.raw&&t.ids.includes(r.id))
    .map(r=>[r.id,r.raw]));
}
function publish(db:DB,c:Claim,result:Publication){
  const {job,token}=c,t=spec(job);
  if(result.context?.needs){
    queue7(db,job.op,job.plan,{...t,id:t.id+"-supplement",deps:[]},{...c.packet.map.basis,needs:result.context.needs});
  }
  const prior=repairRows(t,result),ids=Object.keys(prior);
  if(ids.length){
    const child={...t,id:t.id+"-repair",ids,deps:[],revision:1};
    queue7(db,job.op,job.plan,child,{...empty(),prior});
    event7(db,job.op,"repair",{task:child.id,parent:token,ids,reason:"boolean-format"});
  }
  for(const r of result.rows??[]){
    const question=r.question,repair=ids.includes(r.id);
    const changed=db.prepare("UPDATE study_v7_slot SET state=?,issue=?,question=?,revision=?,batch=? WHERE op=? AND id=? AND question IS NULL AND revision=?")
      .run(question?"published":repair?"repair":"held",r.problem??null,question?JSON.stringify(question):null,repair?1:t.revision,repair?t.id+"-repair":t.id,job.op,r.id,t.revision);
    if(changed.changes!==1)throw fail();
    db.prepare("INSERT INTO study_v7_history VALUES(?,?,?,?,?)").run(job.op,r.id,token,t.revision,JSON.stringify(r));
  }
}

type DirectObservation={meta?:ProviderObservation;kind?:StudyProviderError["kind"];retry?:number};
function captureDirect(db:DB,c:Claim,raw:string|undefined,observation:DirectObservation,received:number) {
  const prior=db.prepare("SELECT hash FROM study_v7_receipt WHERE token=?").get(c.token);
  const hash=digest([raw,observation.meta]);
  if(prior){if(prior.hash!==hash)throw fail();return;}
  let current=true;
  try{pinned(db,c,"intent",received);}catch{current=false;}
  db.prepare("INSERT INTO study_v7_receipt VALUES(?,?,?,?,?)").run(c.token,raw??null,hash,received,Number(!current));
  if(!current){
    if(spec(c.job).authoring==="og1")db.prepare("INSERT INTO study_v7_delivery VALUES(?,?,?,?,-1)")
      .run(c.token,c.job.op,JSON.stringify(observation),received);
    event7(db,c.job.op,"late",{token:c.token,hash,bytes:raw===undefined?null:Buffer.byteLength(raw)});
    return;
  }
  db.prepare("INSERT INTO study_v7_delivery(token,op,observed,at) VALUES(?,?,?,?)")
    .run(c.token,c.job.op,JSON.stringify(observation),received);
  event7(db,c.job.op,"received",{token:c.token,hash,bytes:raw===undefined?null:Buffer.byteLength(raw),
    characters:raw===undefined?null:Array.from(raw).length,firstContentMs:observation.meta?.firstContentMs??null,
    firstProgressMs:observation.meta?.firstProgressMs??null,inputTokens:observation.meta?.input??null,
    completionTokens:observation.meta?.output??null,status:observation.meta?.status??null,modelIdentity:observation.meta?.modelIdentity??null});
}

function directCards(db:DB,op:string){
  return db.prepare("SELECT id,slot,question FROM study_v7_direct_card WHERE op=? ORDER BY ordinal,rowid")
    .all(op).map(row=>({id:String(row.id),slot:row.slot as string|null,question:JSON.parse(String(row.question)) as Question}));
}

// A fenced response is readable evidence, never a new slot or a gradable bank entry.
function fencedCards(db:DB,op:Op,source:ReturnType<typeof source7>,plan:ReturnType<typeof plan7>){
  const rows=db.prepare(`SELECT a.token,a.input,a.task,w.binding,w.payload,r.raw,r.hash,d.observed
    FROM study_v7_delivery d JOIN study_v7_receipt r USING(token)
    JOIN study_v7_attempt a USING(token) JOIN study_v7_wire w USING(token)
    WHERE d.op=? AND a.op=d.op AND a.plan=? AND d.projected=-1 AND a.intent IS NOT NULL AND r.raw IS NOT NULL`)
    .all(op.id,op.plan);
  return rows.flatMap(row=>{
    try{
      const task=plan.tasks.find(t=>t.id===row.task);
      if(!task?.ids.length||typeof row.raw!=="string")return [];
      const {meta,kind}=JSON.parse(String(row.observed)) as DirectObservation;
      if(row.hash!==digest([row.raw,meta]))return [];
      const saved=JSON.parse(String(row.binding));
      const wire=packet(source,task,saved.basis,op.source);
      if(wire.hash!==row.input||wire.serialized!==row.payload||JSON.stringify(wire.map)!==row.binding)return [];
      const output=decode(source,wire.map,row.raw,kind==="unknown"||kind==="truncated");
      return (output.directRows??[]).map(({question,assignedId,ordinal},i)=>{
        const id=task.id+"~archive-"+row.token+"-"+(ordinal??i+1);
        return {id,slot:assignedId,question:{...question,id,gradable:false,occurrence:{token:row.token,ordinal:ordinal??i+1}}};
      });
    }catch{return []}
  });
}

function publishDirect(db:DB,c:Claim,output:Publication) {
  const task=spec(c.job),rows=output.directRows??[],op=c.job.op;
  const allowed=new Set(task.ids),bySlot=Map.groupBy(rows.filter(row=>row.assignedId&&allowed.has(row.assignedId)),row=>row.assignedId!);
  const save=db.prepare("INSERT INTO study_v7_direct_card VALUES(?,?,?,?,?)");
  const update=db.prepare("UPDATE study_v7_slot SET question=?,state=?,issue=? WHERE op=? AND id=? AND batch=? AND state='assigned'");
  for(const id of task.ids){
    const received=bySlot.get(id)??[];
    const variants=task.authoring==="og1"?received.map(row=>row.question):
      [...new Map(received.map(row=>[digest(row.question),row.question])).values()];
    const conflict=variants.length>1;
    const issue=task.authoring&&conflict&&new Set(variants.map(q=>digest(q))).size===1?
      "repeated-author-id":"conflicting-author-versions";
    if(update.run(variants.length===1?JSON.stringify(variants[0]):null,variants.length?"published":"held",
      conflict?issue:variants.length?null:"no-author-item",op,id,c.job.id).changes!==1)throw fail();
    for(const [i,question] of variants.entries()){
      const ordinal=received[i]?.ordinal??i+1;
      const displayId=conflict?id+"~"+(task.authoring?c.token+"-"+ordinal:i+1):id;
      const view={...question,id:displayId,gradable:(!!task.authoring||!conflict)&&!!question.gradable,
        ...(task.authoring?{occurrence:{token:c.token,ordinal}}:{})};
      save.run(op,displayId,id,Number(id.split("-").at(-1)),JSON.stringify(view));
    }
  }
  for(const [i,row] of rows.entries()){
    if(row.assignedId&&allowed.has(row.assignedId))continue;
    const displayId=c.job.id+"~extra-"+(task.authoring?c.token+"-":"")+(row.ordinal??i+1);
    save.run(op,displayId,null,Number.MAX_SAFE_INTEGER,JSON.stringify({...row.question,id:displayId,
      ...(task.authoring?{occurrence:{token:c.token,ordinal:row.ordinal??i+1}}:{})}));
  }
}

function projectDirect(db:DB,c:Claim) {
  const stage=db.prepare(`SELECT d.at,d.observed,r.raw,r.hash FROM study_v7_delivery d
    JOIN study_v7_receipt r USING(token) WHERE d.token=? AND d.projected=0 AND r.late=0`).get(c.token);
  if(!stage)return;
  const at=Number(stage.at),observation=JSON.parse(String(stage.observed)) as DirectObservation;
  const {meta,kind,retry}=observation;
  const raw=typeof stage.raw==="string"?stage.raw:undefined;
  if(stage.hash!==digest([raw,meta]))throw fail();
  let pinnedResult;
  try{pinnedResult=pinned(db,c,"intent",at);}catch{
    db.prepare("UPDATE study_v7_delivery SET projected=-1 WHERE token=?").run(c.token);
    event7(db,c.job.op,"projection-fenced",{token:c.token});
    return;
  }
  const {op,j}=pinnedResult;
  if(bound(db,op,j).hash!==c.packet.hash)throw fail();
  const total=()=>Number(db.prepare("SELECT count(*) n FROM study_v7_slot WHERE op=? AND state='published'").get(op.id)!.n);
  const before=total();
  const unknown=!meta?.status||kind==="unknown";
  const throttle=meta?.status===429&&kind==="throttled";
  const again=throttle&&j.tries===1&&raw===undefined;
  const cooldown=throttle?at+Math.max(20000,retry??0):0;
  const tooLarge=kind==="rejected"&&meta?.contextRejected===true;
  let output:Publication|undefined;
  let issue:string|null=tooLarge?"context-rejected":kind??null;
  if(raw!==undefined){
    try{
      output=decode(source7(db,op),c.packet.map,raw,unknown||kind==="truncated");
    }catch{issue="unreadable-author-output";}
  }
  if(output?.partial)issue=issue??"partial-output";
  if(output&&spec(j).ids.length)publishDirect(db,c,output);
  const state=unknown?"unknown":again?"ready":output?"done":"held";
  if(state==="held"||state==="unknown")db.prepare("UPDATE study_v7_slot SET state='held',issue=? WHERE op=? AND batch=? AND state='assigned'")
    .run(issue??state,op.id,j.id);
  db.prepare("UPDATE study_v7_task SET state=?,issue=?,output=?,ready=CASE WHEN ? THEN ? ELSE ready END WHERE token=?")
    .run(state,issue,output?JSON.stringify({context:output.context,summary:output.summary}):null,Number(again),cooldown,c.token);
  db.prepare("UPDATE study_v7_attempt SET status=?,ended=?,observation=? WHERE token=?")
    .run(state,unknown?null:at,JSON.stringify(meta??null),c.token);
  db.prepare("UPDATE study_v7_control SET cooldown=max(cooldown,?),rpm=min(rpm,?)").run(cooldown,meta?.requestLimit||40);
  if(tooLarge)partition(db,op,j,"context-rejected");
  const after=total();
  for(const count of [1,100,200,300,400])if(before<count&&after>=count)
    event7(db,op.id,"milestone",{count,total:after,elapsed:Date.now()-op.created});
  event7(db,op.id,"persist",{token:c.token,state,issue,total:after,published:after-before,
    ...(spec(j).authoring?{partial:!!output?.partial,readable:output?.directRows?.map((row,i)=>({
      ordinal:row.ordinal??i+1,slot:row.assignedId,gradable:!!row.question.gradable,
      optionCount:row.question.options.length,keyCount:row.question.options.filter(o=>o.correct===true).length,
      recoveredExplanation:row.recoveredExplanation}))}:{}),
    received:output?.directRows?.length??null,elapsed:Date.now()-op.created,status:meta?.status??null});
  db.prepare("UPDATE study_v7_delivery SET projected=1 WHERE token=?").run(c.token);
  advance(db,op);
}

function recoverDirectDelivery(db:DB) {
  const pending=db.prepare("SELECT token,op FROM study_v7_delivery WHERE projected=0").all();
  for(const row of pending){
    const token=String(row.token),id=String(row.op);
    db.exec("SAVEPOINT recover_delivery");
    try{
      const op=get7(db,id);
      const job=db.prepare("SELECT * FROM study_v7_task WHERE op=? AND token=?").get(id,token) as Job|undefined;
      if(!job||op.stopped||job.state!=="intent"){
        db.prepare("UPDATE study_v7_delivery SET projected=-1 WHERE token=?").run(token);
        event7(db,id,"projection-fenced",{token});
      }else{
        const responseModel=plan7(db,id,job.plan).responseModel??nemotronResponseModel;
        projectDirect(db,{job,token,fence:op.fence,packet:bound(db,op,job),responseModel});
      }
      db.exec("RELEASE recover_delivery");
    }catch(error){
      db.exec("ROLLBACK TO recover_delivery; RELEASE recover_delivery");
      if((error as NodeJS.ErrnoException)?.code==="ERR_SQLITE_ERROR")throw error;
      // Retain the immutable receipt. Never schedule a second send for this token.
      db.prepare("UPDATE study_v7_delivery SET projected=-1 WHERE token=?").run(token);
      db.prepare("UPDATE study_v7_task SET state='unknown',issue='projection-unverified' WHERE token=? AND state='intent'").run(token);
      db.prepare("UPDATE study_v7_attempt SET status='unknown' WHERE token=? AND status='intent'").run(token);
      db.prepare(`UPDATE study_v7_slot SET state='held',issue='projection-unverified'
        WHERE op=? AND state='assigned' AND batch=(SELECT task FROM study_v7_attempt WHERE token=?)`).run(id,token);
      event7(db,id,"projection-unverified",{token});
    }
  }
}
// Unknown outcomes retain their permit. A stale worker can retain evidence but cannot publish.
export function finish7(db:DB,c:Claim,raw:string|undefined,meta:ProviderObservation|undefined,
  error?:StudyProviderError,now=Date.now()){
  const {token,job}=c;
  const receipt=db.prepare("SELECT hash FROM study_v7_receipt WHERE token=?").get(token);
  if(receipt){
    if(receipt.hash!==digest([raw,meta]))throw fail();
    return;
  }
  let live;
  try{
    live=pinned(db,c,"intent",now);
    if(job.id===contextChild&&bound(db,live.op,live.j).hash!==c.packet.hash)throw fail();
  }catch{
    db.prepare("INSERT INTO study_v7_receipt VALUES(?,?,?,?,1)").run(token,raw??null,digest([raw,meta]),now);
    event7(db,job.op,"late",{token});return;
  }
  const {op,j}=live;
  if(job.id!==contextChild&&bound(db,op,j).hash!==c.packet.hash)throw fail();
  const unknown=!meta||error?.kind==="unknown"||!meta.status;
  db.prepare("INSERT INTO study_v7_receipt VALUES(?,?,?,?,0)").run(token,raw??null,digest([raw,meta]),now);
  let output:Publication|undefined,issue:string|null=error?.kind??null;
  const modelMismatch=!unknown&&meta.status===200&&meta.returned!==c.responseModel;
  if(modelMismatch){
    issue="provider-model-mismatch";
    if(!singleEvent(db,op.id,providerIdentityHold))
      event7(db,op.id,providerIdentityHold,{token,expected:c.responseModel,observed:meta.returned});
  }
  const tooLarge=error?.kind==="rejected"&&meta?.contextRejected===true&&[400,413,422].includes(meta.status??0);
  if(tooLarge)issue="context-rejected";
  const throttle=error?.kind==="throttled"&&meta?.status===429;
  const retry=throttle&&j.tries===1&&j.id!==contextChild&&!singleEvent(db,op.id,lessonKind);
  const cooldown=throttle?now+Math.max(20000,error!.retry):0;
  if(!unknown&&meta.status===200&&meta.returned===c.responseModel&&raw!==undefined&&
    (meta.finish==="stop"||j.id!==contextChild&&meta.finish==="length")){
    try{output=decode(source7(db,op),c.packet.map,raw,meta.finish==="length");issue=null}
    catch{issue="invalid-output"}
  }
  if(j.id===contextChild&&!output&&!issue)issue="incomplete-map";
  if(output)publish(db,c,output);
  const state=unknown?"unknown":retry?"ready":output?"done":"held";
  db.prepare("UPDATE study_v7_task SET state=?,issue=?,output=?,ready=CASE WHEN ? THEN ? ELSE ready END WHERE token=?")
    .run(state,issue,output?JSON.stringify(output):null,Number(retry),cooldown,token);
  db.prepare("UPDATE study_v7_attempt SET status=?,ack=coalesce(ack,?),ended=?,observation=? WHERE token=?")
    .run(state,unknown?null:now,unknown?null:now,JSON.stringify(meta??null),token);
  db.prepare("UPDATE study_v7_control SET cooldown=max(cooldown,?),rpm=min(rpm,?)").run(cooldown,meta?.requestLimit||40);
  if(state==="held"||state==="unknown")db.prepare("UPDATE study_v7_slot SET state='held',issue=? WHERE op=? AND batch=? AND question IS NULL")
    .run(issue??state,op.id,j.id);
  if(tooLarge)partition(db,op,j,"context-rejected");
  const total=Number(db.prepare("SELECT count(*) AS n FROM study_v7_slot WHERE op=? AND question IS NOT NULL").get(op.id)?.n);
  const added=output?.rows?.filter(r=>r.question).length??0;
  for(const count of [1,100,200,300,400])if(total-added<count&&total>=count)
    event7(db,op.id,"milestone",{count,total,elapsed:now-op.created});
  event7(db,op.id,"persist",{token,state,issue,total,elapsed:now-op.created,outputBytes:raw===undefined?null:Buffer.byteLength(raw),status:meta?.status??null,
    ...(c.packet.map.version==="v7/4"&&output?.context?{missing:output.context.missing,
      ...(output.context.linkSlots?{acceptedSlots:Object.keys(output.context.linkSlots)}:{})}:{}),
    published:output?.rows?.filter(r=>r.question).length??0});
  advance(db,op);
}

// Offline only. Main must pin the original evidence before opening this transaction.
// No worker entry point calls this. Never advance dependencies or replay a request.
type ReceiptPin={task:string;token:string;wire:string;receipt:string};
type RepairPins={op:string;source:string;plan:string;receipts:ReceiptPin[]};
export function repairReceipts7(pins:RepairPins){
  const entries=pins.receipts;
  if(!entries.length||entries.length>64||unique(entries.map(r=>r.task)).length!==entries.length||
    unique(entries.map(r=>r.token)).length!==entries.length)throw fail();
  return transaction7(db=>{
    const op=get7(db,pins.op);
    if(!op||!op.finished||op.stopped||op.fence!==0||op.source!==pins.source||op.plan!==pins.plan||
      db.prepare("SELECT 1 FROM study_v7_op WHERE stopped=0 AND finished IS NULL LIMIT 1").get()||
      db.prepare("SELECT 1 FROM study_v7_task WHERE state IN ('claimed','intent','ready','waiting','paused','partitioned','unknown') LIMIT 1").get()||
      db.prepare("SELECT 1 FROM study_v7_attempt WHERE ended IS NULL AND (intent IS NOT NULL OR status!='cancelled') LIMIT 1").get())throw fail();
    const source=source7(db,op),plan=plan7(db,op.id,op.plan);
    if(plan.source!==op.source)throw fail();
    if(source.identity.connectedAt)verify7(db,op.owner,source.identity.connectedAt);
    const kind="mechanical-receipts-v1";
    const prior=db.prepare("SELECT detail FROM study_v7_event WHERE op=? AND kind=?").all(op.id,kind);
    const tasks=jobs(db,op.id);
    const events=db.prepare("SELECT kind,detail FROM study_v7_event WHERE op=? AND kind IN ('claim','intent','persist') ORDER BY seq")
      .all(op.id).map(e=>({kind:e.kind,data:JSON.parse(String(e.detail))}));
    const changes=entries.map(pin=>{
      const {token,task}=pin;
      const j=tasks.find(row=>row.id===task),t=plan.tasks.find(row=>row.id===task);
      if(!j||!t||t.revision||t.range||!["Q02","Q04","D03"].includes(t.lane)||j.lane!==t.lane||
        j.plan!==op.plan||j.token!==token||j.basis!==null||j.spec!==JSON.stringify(t))throw fail();
      const wire=packet(source,t,empty(),op.source);
      const a=db.prepare("SELECT * FROM study_v7_attempt WHERE token=? AND op=? AND task=? AND plan=? AND fence=? AND claimed<=intent AND intent<=ack AND ack<=ended AND ended<=?")
        .get(token,op.id,task,op.plan,op.fence,op.finished!);
      const w=db.prepare("SELECT * FROM study_v7_wire WHERE token=?").get(token);
      const r=db.prepare("SELECT * FROM study_v7_receipt WHERE token=? AND late=0").get(token);
      if(!a||!w||!r||a.input!==pin.wire||wire.hash!==pin.wire||w.binding!==JSON.stringify(wire.map)||
        w.payload!==wire.serialized||w.bytes!==Buffer.byteLength(wire.serialized)||r.at!==a.ended||
        r.hash!==pin.receipt||typeof r.raw!=="string"||typeof a.observation!=="string")throw fail();
      const meta=JSON.parse(a.observation);
      if(meta?.status!==200||meta.returned!==nemotronResponseModel||meta.finish!=="stop"||
        digest([r.raw,meta])!==pin.receipt||JSON.stringify(meta)!==a.observation)throw fail();
      const trace=events.filter(e=>e.data.token===token);
      if(trace.map(e=>e.kind).join(",")!=="claim,intent,persist")throw fail();
      const claim=trace[0].data,persist=trace[2].data;
      if(claim.task!==task||claim.wire!==wire.hash||claim.body!==sha(w.payload)||persist.status!==200||
        persist.outputBytes!==Buffer.byteLength(r.raw)||persist.state!==a.status||
        persist.issue!==(t.lane==="D03"?"invalid-output":null))throw fail();
      const output=decode(source,wire.map,r.raw);
      const evidence={task,token,wire:wire.hash,receipt:r.hash,attempt:digest(a),binding:sha(w.binding),
        payload:sha(w.payload),raw:sha(r.raw),spec:sha(j.spec)};
      if(t.lane==="D03"){
        if(a.status!=="held"||output.normalization!=="global-gap-echo"||!output.context?.facts.length)throw fail();
        const after=JSON.stringify(output);
        if(prior.length){
          if(j.state!=="done"||j.output!==after||j.issue!==null)throw fail();
        }else if(db.prepare("UPDATE study_v7_task SET state='done',issue=NULL,output=? WHERE op=? AND id=? AND token=? AND state='held' AND issue='invalid-output' AND output IS NULL")
          .run(after,op.id,task,token).changes!==1)throw fail();
        return {...evidence,reason:output.normalization,before:{state:"held",issue:"invalid-output",output:null},
          after:sha(after),ids:output.context.facts.map(f=>f.id)};
      }
      // The old publication and its per-ID decisions are immutable evidence, even after recovery.
      const before=decode(source,wire.map,r.raw,false,"original");
      if(a.status!=="done"||j.state!=="done"||j.issue!==null||j.output!==JSON.stringify(before)||!before.rows||!output.rows)throw fail();
      const ids:string[]=[];
      for(const [i,row] of output.rows.entries()){
        const old=before.rows[i];
        if(!db.prepare("SELECT 1 FROM study_v7_history WHERE op=? AND id=? AND token=? AND revision=0 AND decision=?")
          .get(op.id,row.id,token,JSON.stringify(old)))throw fail();
        if(old.question&&!db.prepare("SELECT 1 FROM study_v7_slot WHERE op=? AND id=? AND role=? AND batch=? AND revision=0 AND state='published' AND question=?")
          .get(op.id,row.id,t.lane,task,JSON.stringify(old.question)))throw fail();
        if(JSON.stringify(row)===JSON.stringify(old))continue;
        if(!row.question||row.reason!=="complexity-integer"||old.id!==row.id||old.problem!=="missing-question-fields"||
          digest(old.raw)!==digest(row.raw))throw fail();
        const question=JSON.stringify(row.question);
        const key=[op.id,row.id,t.lane,task];
        if(prior.length){
          if(!db.prepare("SELECT 1 FROM study_v7_slot WHERE op=? AND id=? AND role=? AND batch=? AND revision=0 AND state='published' AND issue IS NULL AND question=?")
            .get(...key,question))throw fail();
        }else if(db.prepare("SELECT 1 FROM study_v7_practice WHERE op=? AND question=?").get(op.id,row.id)||
          db.prepare("UPDATE study_v7_slot SET state='published',issue=NULL,question=? WHERE op=? AND id=? AND role=? AND batch=? AND revision=0 AND state='held' AND issue='missing-question-fields' AND question IS NULL")
            .run(question,...key).changes!==1)throw fail();
        ids.push(row.id);
      }
      if(!ids.length)throw fail();
      return {...evidence,reason:"complexity-integer",before:{state:"held",issue:"missing-question-fields",question:null},
        original:sha(j.output),after:digest(output),ids};
    });
    const detail={op:op.id,source:op.source,plan:op.plan,finished:op.finished,changes};
    if(prior.length){
      if(prior.length!==1||prior[0].detail!==JSON.stringify(detail))throw fail();
      return [];
    }
    event7(db,op.id,kind,detail);
    return changes;
  });
}

// Explicit offline continuation. No route, tick, or resume creates these events.
const derivedKind="d03-derived-v2",admittedKind="d04-admitted-v2",releasedKind="d04-released-v2";
function singleEvent(db:DB,id:string,kind:string){
  const rows=db.prepare("SELECT detail FROM study_v7_event WHERE op=? AND kind=?").all(id,kind);
  if(rows.length>1)throw fail();
  return rows.length?JSON.parse(String(rows[0].detail)):undefined;
}
function drained(db:DB){
  const pulse=db.prepare("SELECT pulse FROM study_v7_control WHERE id=1").get()?.pulse;
  if(typeof pulse!=="number"||Date.now()-pulse<45000||
    db.prepare("SELECT 1 FROM study_v7_op WHERE stopped=0 AND finished IS NULL LIMIT 1").get()||
    db.prepare("SELECT 1 FROM study_v7_task WHERE state IN ('claimed','intent','unknown','waiting','paused','partitioned','ready') LIMIT 1").get()||
    db.prepare("SELECT 1 FROM study_v7_attempt WHERE ended IS NULL LIMIT 1").get())throw fail();
}
function databasePin(db:DB){
  const path=String(db.prepare("SELECT path FROM study_v7_control WHERE id=1").get()?.path);
  const stat=statSync(path,{bigint:true});
  return digest([path,String(stat.dev),String(stat.ino),String(stat.birthtimeNs)]);
}
function custody(db:DB,op:Op,seq:number){
  const source=source7(db,op),plan=plan7(db,op.id,op.plan);
  if(!source.identity.connectedAt||!source.identity.fingerprint||op.stopped||op.kind!=="quiz"||plan.source!==op.source)throw fail();
  verify7(db,op.owner,source.identity.connectedAt);
  const ledger=db.prepare(`SELECT a.*,w.binding,w.payload,w.bytes,r.raw,r.hash,r.at,r.late FROM study_v7_attempt a
    LEFT JOIN study_v7_wire w USING(token) LEFT JOIN study_v7_receipt r USING(token)
    WHERE a.op=? AND a.task<>? ORDER BY a.rowid`).all(op.id,contextChild);
  const events=db.prepare("SELECT * FROM study_v7_event WHERE op=? ORDER BY seq LIMIT ?").all(op.id,seq);
  if(events.length!==seq)throw fail();
  const inventory=digest([jobs(db,op.id).filter(j=>j.id!==contextChild),slots(db,op.id),
    db.prepare("SELECT * FROM study_v7_history WHERE op=? ORDER BY rowid").all(op.id),
    db.prepare("SELECT * FROM study_v7_practice WHERE op=? ORDER BY rowid").all(op.id),ledger,events]);
  return {op:op.id,plan:op.plan,source:op.source,revision:op.revision,fingerprint:source.identity.fingerprint,
    owner:digest([op.owner,op.doc,op.md5,op.nonce,op.created]),database:databasePin(db),
    seq,inventory,fetches:ledger.filter(a=>a.intent!==null).length,published:slots(db,op.id).filter(s=>s.question).length};
}
export function inspectContext7(id:string){
  return transaction7(db=>{
    drained(db);
    const op=get7(db,id);
    if(!op?.finished||op.fence||singleEvent(db,id,derivedKind))throw fail();
    return {...custody(db,op,op.seq),finished:op.finished,fence:op.fence};
  });
}
type ContextPins=ReturnType<typeof inspectContext7>;
function checkPins(db:DB,op:Op,pins:ContextPins){
  if(pins.fence!==0||!pins.finished||digest({...custody(db,op,pins.seq),finished:pins.finished,fence:pins.fence})!==digest(pins))throw fail();
}
function originalTrace(db:DB,op:Op,j:Job,wire:ReturnType<typeof packet>,unsent=false,failedReceipt?:string){
  const a=db.prepare(`SELECT a.*,w.binding,w.payload,w.bytes,r.raw,r.hash,r.at,r.late FROM study_v7_attempt a
    JOIN study_v7_wire w USING(token) LEFT JOIN study_v7_receipt r USING(token)
    WHERE a.op=? AND a.task=? AND a.plan=? AND a.token=? AND a.fence=?`).get(op.id,j.id,op.plan,j.token,op.fence);
  if(!a||j.plan!==op.plan||a.input!==wire.hash||a.binding!==JSON.stringify(wire.map)||a.payload!==wire.serialized||
    a.bytes!==Buffer.byteLength(wire.serialized)||!a.ended||Number(a.claimed)>Number(a.ended)||Number(a.ended)>Number(op.finished))throw fail();
  const trace=db.prepare("SELECT kind,detail FROM study_v7_event WHERE op=? ORDER BY seq").all(op.id)
    .map(e=>({kind:e.kind,data:JSON.parse(String(e.detail))})).filter(e=>e.data.token===j.token&&e.kind!=="capacity");
  const claim=trace[0]?.data;
  if(claim?.task!==j.id||claim.wire!==wire.hash||claim.body!==sha(wire.serialized))throw fail();
  const kinds=trace.map(e=>e.kind).join(",");
  if(unsent){
    if(kinds!=="claim,before-send"||a.status!=="unsent"||a.intent!==null||a.ack!==null||a.hash!==null||
      trace[1].data.reason!=="input-overflow"||inputBudget(wire.serialized).reason!=="input-overflow"||
      db.prepare("SELECT count(*) n FROM study_v7_attempt WHERE op=? AND task=?").get(op.id,j.id)?.n!==1)throw fail();
    return "";
  }
  if(db.prepare("SELECT count(*) n FROM study_v7_attempt WHERE op=? AND task=? AND intent IS NOT NULL").get(op.id,j.id)?.n!==1||
    j.tries!==1||!["held","done"].includes(String(a.status))||
    (j.lane==="D04"&&a.status!==(failedReceipt?"held":"done"))||kinds!=="claim,intent,fetch,persist"||!a.intent||!a.ack||a.late!==0||a.at!==a.ended||
    !(a.claimed!<=a.intent&&a.intent<=a.ack&&a.ack<=a.ended)||typeof a.raw!=="string"||typeof a.observation!=="string"||
    trace[3].data.status!==200||trace[3].data.state!==a.status||trace[3].data.outputBytes!==Buffer.byteLength(a.raw))throw fail();
  if(failedReceipt&&(j.id!==contextChild||a.hash!==failedReceipt||trace[3].data.issue!=="invalid-output"||
    trace[3].data.total!==172||trace[3].data.published!==0||
    !(a.intent<=trace[2].data.start&&trace[2].data.start<=a.ack)))throw fail();
  const meta=JSON.parse(a.observation);
  if(meta.status!==200||meta.returned!==nemotronResponseModel||meta.finish!=="stop"||digest([a.raw,meta])!==a.hash)throw fail();
  return a.raw;
}
function pristine(db:DB,op:Op,rows:Job[],tasks:Task[]){
  const consumers=tasks.filter(t=>t.lane==="Q03"||t.lane==="Q05"||t.id==="Summary-book"||
    t.lane==="Summary"&&rows.find(j=>j.id===t.id)?.issue==="missing-group");
  if(consumers.filter(t=>t.lane==="Q03"||t.lane==="Q05"||t.id==="Summary-book").length!==13||
    consumers.flatMap(t=>t.ids).length!==90||consumers.length!==23)throw fail();
  for(const t of consumers){
    const j=rows.find(row=>row.id===t.id);
    const issue=t.ids.length?"missing-distinct-focus":t.scope?"missing-group":"missing-map";
    if(!j||j.state!=="held"||j.issue!==issue||j.token!==null||j.tries||j.lease||j.output!==null||
      j.plan!==op.plan||j.spec!==JSON.stringify(t)||j.lane!==t.lane||t.revision||
      rows.some(r=>r.id.startsWith(t.id+"-"))||
      db.prepare("SELECT 1 FROM study_v7_attempt WHERE op=? AND task=?").get(op.id,t.id))throw fail();
    const events=db.prepare("SELECT kind,detail FROM study_v7_event WHERE op=? AND json_extract(detail,'$.task')=?").all(op.id,t.id);
    if(events.length!==1||events[0].kind!=="held"||JSON.parse(String(events[0].detail)).dependency!==digest(JSON.parse(j.basis!)))throw fail();
    for(const id of t.ids){
      if(!db.prepare("SELECT 1 FROM study_v7_slot WHERE op=? AND id=? AND role=? AND batch=? AND state='held' AND issue=? AND revision=0 AND question IS NULL")
        .get(op.id,id,t.lane,t.id,issue)||db.prepare("SELECT 1 FROM study_v7_history WHERE op=? AND id=?").get(op.id,id)||
        db.prepare("SELECT 1 FROM study_v7_practice WHERE op=? AND question=?").get(op.id,id))throw fail();
    }
  }
  return consumers;
}
function deriveCheckpoint(db:DB,op:Op,pins:ContextPins){
  const source=source7(db,op),plan=plan7(db,op.id,op.plan),rows=jobs(db,op.id);
  const roots=plan.tasks.filter(t=>t.lane==="D03"),contexts:Record<string,Context>={};
  const seal=singleEvent(db,op.id,"mechanical-receipts-v1");
  if(roots.length!==11||unique(roots.map(t=>t.scope)).length!==11||rows.filter(j=>j.lane==="D03").length!==11||
    !seal||seal.op!==op.id||!Array.isArray(seal.changes)||seal.plan!==op.plan||seal.source!==op.source||seal.finished!==pins.finished||pins.published!==172||pins.fetches!==84||
    plan.counts.Q03!==30||plan.counts.Q05!==60)throw fail();
  pristine(db,op,rows,plan.tasks);
  const attempts=db.prepare("SELECT * FROM study_v7_attempt WHERE op=?").all(op.id);
  for(const a of attempts){
    const fetched=db.prepare("SELECT count(*) n FROM study_v7_event WHERE op=? AND kind='fetch' AND json_extract(detail,'$.token')=?").get(op.id,a.token)?.n;
    const r=db.prepare("SELECT * FROM study_v7_receipt WHERE token=?").get(a.token);
    if(!a.ended||a.fence!==op.fence||a.plan!==op.plan||
      (a.intent===null?fetched!==0||r||a.status!=="unsent":
        fetched!==1||!a.ack||!r||r.late!==0||r.at!==a.ended||!["done","held","ready"].includes(String(a.status))))throw fail();
  }
  const provenance=roots.map(t=>{
    const j=rows.find(r=>r.id===t.id)!;
    if(!j||j.lane!=="D03"||j.spec!==JSON.stringify(t)||j.basis!==null)throw fail();
    const wire=packet(source,t,empty(),op.source),raw=originalTrace(db,op,j,wire);
    const {context:ctx,echo}=deriveD03(source,wire.map,raw);
    if(ctx.missing.some(s=>s.startsWith(t.id+"/fact-")))throw fail();
    const changes=seal.changes.filter((r:ReceiptPin)=>r.task===t.id);
    if(j.state==="done"){
      if(digest(ctx)!==digest(context(j))||j.issue!==null||!j.output)throw fail();
      const r=changes[0];
      if(t.id==="D03-8"?changes.length>0:changes.length!==1||!echo||r.reason!=="global-gap-echo"||
        r.token!==j.token||r.wire!==wire.hash||r.raw!==sha(raw)||r.after!==sha(j.output)||
        r.receipt!==db.prepare("SELECT hash FROM study_v7_receipt WHERE token=?").get(j.token)?.hash)throw fail();
    }else{
      if(changes.length||j.state!=="held"||j.issue!=="invalid-output"||j.output!==null)throw fail();
      contexts[t.id]=ctx;
    }
    return {task:t.id,token:j.token,wire:wire.hash,raw:sha(raw),context:digest(ctx),echo,facts:ctx.facts.length};
  });
  if(Object.keys(contexts).length!==5||provenance.reduce((n,r)=>n+r.facts,0)!==535)throw fail();
  const parent=rows.find(j=>j.id==="D04")!,supp=rows.find(j=>j.id==="D04-supplement")!;
  const t=plan.tasks.find(t=>t.id==="D04")!;
  if(rows.filter(j=>j.lane==="D04").length!==2||!parent||!supp||parent.lane!=="D04"||supp.lane!=="D04"||parent.state!=="done"||parent.issue!==null||parent.spec!==JSON.stringify(t)||
    supp.state!=="held"||supp.issue!=="input-overflow"||supp.output!==null||supp.tries!==0||
    supp.spec!==JSON.stringify({...t,id:supp.id,deps:[]})||!parent.token||!supp.token||parent.token===supp.token)throw fail();
  const basis=JSON.parse(parent.basis!) as Basis;
  const first=packet(source,t,basis,op.source),raw=originalTrace(db,op,parent,first),root=envelope(raw);
  const needs=context(parent)?.needs;
  const eighth=context(rows.find(j=>j.id==="D03-8")!);
  if(!eighth||eighth.facts.length!==37||digest(basis.facts)!==digest(eighth.facts)||unique(basis.facts.map(f=>f.group)).length!==1||
    !needs||needs.length!==5||("links" in root&&(!Array.isArray(root.links)||root.links.length))||
    ("lane" in root&&root.lane!=="D04")||Object.keys(root).some(k=>!["needs","links","missing","lane"].includes(k))||context(parent)?.links.length||
    JSON.stringify(decode(source,first.map,raw))!==parent.output||supp.basis!==JSON.stringify({...basis,needs}))throw fail();
  const second=packet(source,spec(supp),{...basis,needs},op.source);
  originalTrace(db,op,supp,second,true);
  const child={...t,id:contextChild,deps:[]};
  const all=roots.map(t=>contexts[t.id]??context(rows.find(j=>j.id===t.id)!)!);
  const facts=all.flatMap(c=>c.facts),missing=all.flatMap((c,i)=>[...c.missing,...(c.gaps.length?[roots[i].id+" gaps "+c.gaps.length]:[])]);
  const full={facts,links:[],missing,requiredLinks:60};
  const wire=packet(source,child,full,op.source),budget=inputBudget(wire.serialized);
  if(budget.reason)throw new AppError(409,contextChild+" "+budget.reason+" ("+budget.bytes+" bytes)");
  if(unique(facts.map(f=>f.id)).length!==facts.length)throw fail();
  return {pins,contexts,provenance,parent:{token:parent.token,wire:first.hash,raw:sha(raw),needs},
    supplement:{token:supp.token,wire:second.hash},spec:child,basis:digest(full),wire:wire.hash,bytes:budget.bytes};
}
type Derived=ReturnType<typeof deriveCheckpoint>;
function fullBasis(db:DB,op:Op,d:Derived){
  const rows=jobs(db,op.id);
  const contexts=d.provenance.map(p=>{
    const ctx=d.contexts[p.task]??context(rows.find(j=>j.id===p.task)!);
    if(!ctx||digest(ctx)!==p.context)throw fail();
    return ctx;
  });
  const missing=contexts.flatMap((c,i)=>[...c.missing,...(c.gaps.length?[d.provenance[i].task+" gaps "+c.gaps.length]:[])]);
  const basis:Basis={facts:contexts.flatMap(c=>c.facts),links:[],missing,requiredLinks:60};
  if(digest(basis)!==d.basis)throw fail();
  return basis;
}
export function deriveContext7(pins:ContextPins){
  return transaction7(db=>{
    drained(db);
    const op=get7(db,pins.op)!;
    checkPins(db,op,pins);
    const prior=singleEvent(db,op.id,derivedKind);
    if(op.finished!==pins.finished||op.fence!==pins.fence||op.seq!==pins.seq+Number(!!prior))throw fail();
    const d=deriveCheckpoint(db,op,pins);
    if(prior&&digest(prior)!==digest(d))throw fail();
    if(!prior)event7(db,op.id,derivedKind,d);
    return {seal:digest(d),wire:d.wire,bytes:d.bytes,roots:d.provenance};
  });
}
export function admitContext7(pins:ContextPins,seal:string){
  return transaction7(db=>{
    const op=get7(db,pins.op)!;
    const d=singleEvent(db,op.id,derivedKind) as Derived,prior=singleEvent(db,op.id,admittedKind);
    if(!d||digest(d)!==seal||digest(d.pins)!==digest(pins))throw fail();
    checkPins(db,op,pins);
    if(prior){
      const j=jobs(db,op.id).find(j=>j.id===contextChild);
      if(!j||prior.seal!==seal||j.spec!==JSON.stringify(d.spec)||j.basis!==JSON.stringify(fullBasis(db,op,d))||op.fence!==pins.fence+1)throw fail();
      return false;
    }
    drained(db);
    if(op.seq!==pins.seq+1||op.finished!==pins.finished||op.fence!==pins.fence||digest(deriveCheckpoint(db,op,pins))!==seal)throw fail();
    if(db.prepare("UPDATE study_v7_op SET fence=fence+1,finished=NULL WHERE id=? AND stopped=0 AND fence=? AND seq=? AND finished=?")
      .run(op.id,pins.fence,op.seq,pins.finished).changes!==1)throw fail();
    queue7(db,op.id,op.plan,d.spec,fullBasis(db,op,d));
    event7(db,op.id,admittedKind,{seal,wire:d.wire,fence:op.fence+1});
    return true;
  });
}
function sealedChild(db:DB,op:Op,j:Job){
  if(singleEvent(db,op.id,lessonKind))throw fail();
  const d=singleEvent(db,op.id,derivedKind) as Derived;
  if(!d)throw fail();
  checkPins(db,op,d.pins);
  return childWire(db,op,j);
}
function childWire(db:DB,op:Op,j:Job){
  const d=singleEvent(db,op.id,derivedKind) as Derived,a=singleEvent(db,op.id,admittedKind);
  if(!d||!a||a.seal!==digest(d)||a.wire!==d.wire||op.fence!==a.fence||op.fence!==d.pins.fence+1||
    j.plan!==op.plan||j.spec!==JSON.stringify(d.spec)||j.basis!==JSON.stringify(fullBasis(db,op,d))||
    singleEvent(db,op.id,releasedKind))throw fail();
  const wire=packet(source7(db,op),d.spec,fullBasis(db,op,d),op.source);
  if(wire.hash!==d.wire||inputBudget(wire.serialized).reason||Buffer.byteLength(wire.serialized)!==d.bytes)throw fail();
  const attempts=db.prepare("SELECT token,intent,input,status FROM study_v7_attempt WHERE op=? AND task=?").all(op.id,j.id);
  if(attempts.some(r=>r.input!==d.wire||r.token!==j.token&&(r.intent!==null||r.status!=="unsent"))||
    attempts.filter(r=>r.intent!==null).length!==j.tries||j.tries>1)throw fail();
  return wire;
}
type MapApproval={token:string;receipt:string;output:string;seq:number;finished:number};
export function releaseContext7(pins:ContextPins,seal:string,approval:MapApproval){
  return transaction7(db=>{
    const op=get7(db,pins.op)!,rows=jobs(db,op.id),j=rows.find(r=>r.id===contextChild);
    const d=singleEvent(db,op.id,derivedKind) as Derived,prior=singleEvent(db,op.id,releasedKind);
    if(!d||digest(d)!==seal||digest(d.pins)!==digest(pins)||!j||j.token!==approval.token||j.state!=="done"||
      op.stopped||op.fence!==pins.fence+1||op.source!==pins.source||op.plan!==pins.plan||j.tries!==1||
      !j.output||sha(j.output)!==approval.output)throw fail();
    const source=source7(db,op);
    verify7(db,op.owner,source.identity.connectedAt!);
    if(prior){
      if(prior.seal!==seal||digest(prior.approval)!==digest(approval))throw fail();
      return [];
    }
    drained(db);
    if(op.seq!==approval.seq||!op.finished||op.finished!==approval.finished||
      db.prepare("SELECT hash FROM study_v7_receipt WHERE token=?").get(j.token)?.hash!==approval.receipt)throw fail();
    const wire=sealedChild(db,op,j),raw=originalTrace(db,op,j,wire);
    const output=decode(source,wire.map,raw),links=output.context?.links;
    if(!links?.length||JSON.stringify(output)!==j.output)throw fail();
    const {facts,missing}=wire.map.basis,plan=plan7(db,op.id,op.plan);
    const consumers=pristine(db,op,rows,plan.tasks),offset=new Map<string,number>();
    const issued:Record<string,string>={},held:Record<string,{reason:string;bytes?:number}>={};
    for(const task of consumers){
      const current=rows.find(r=>r.id===task.id)!;
      let basis:Basis;
      if(task.lane==="Summary"){
        if(task.scope){
          const group=d.contexts[task.deps[0]]??context(rows.find(r=>r.id===task.deps[0])!);
          if(!group?.facts.length||group.facts.some(f=>f.group!==task.scope))throw fail();
          basis={...empty(),facts:group.facts,missing:group.missing};
        }else basis={facts,links,missing:output.context!.missing};
      }else{
        const start=offset.get(task.lane)??0;
        offset.set(task.lane,start+task.ids.length);
        const focus=links.slice(start,start+task.ids.length);
        if(focus.length!==task.ids.length){held[task.id]={reason:"missing-distinct-focus"};continue}
        const wanted=new Set(focus.flatMap(l=>l.facts));
        basis={facts:facts.filter(f=>wanted.has(f.id)),links:focus,overview:links,missing};
        if(basis.facts.length!==wanted.size)throw fail();
      }
      const next=packet(source,task,basis,op.source);
      const budget=inputBudget(next.serialized);
      if(budget.reason){held[task.id]={reason:budget.reason,bytes:budget.bytes};continue}
      if(db.prepare("UPDATE study_v7_task SET state='waiting' WHERE op=? AND id=? AND state='held' AND token IS NULL AND tries=0")
        .run(op.id,task.id).changes!==1)throw fail();
      if(db.prepare("UPDATE study_v7_slot SET state='assigned',issue=NULL WHERE op=? AND batch=? AND state='held' AND question IS NULL")
        .run(op.id,task.id).changes!==task.ids.length)throw fail();
      release(db,op,current,basis);
      issued[task.id]=next.hash;
    }
    if(!Object.keys(issued).length||db.prepare("UPDATE study_v7_op SET finished=NULL WHERE id=? AND finished=? AND fence=?")
      .run(op.id,op.finished,op.fence).changes!==1)throw fail();
    event7(db,op.id,releasedKind,{seal,approval,issued,held});
    return Object.keys(issued);
  });
}

// Main-only offline decision. A failed final map is evidence of closure only.
// Its link positions and text never enter the lesson requests.
const lessonKind="lesson-summaries-v1";
type LessonApproval=Omit<MapApproval,"output">;
const lessonIds=[1,2,3,4,5,6,7,9,10,11].map(n=>"Summary-"+n);
const lessonTask=(t:Task)=>lessonIds.includes(t.id)&&t.lane==="Summary"&&!!t.scope&&!t.ids.length&&
  !t.revision&&t.deps.length===1&&t.deps[0]===t.id.replace("Summary-","D03-");
function lessonPin(w:ReturnType<typeof packet>){
  return {source:w.map.source,dependency:digest(w.map.basis),wire:w.hash,body:sha(w.serialized),bytes:Buffer.byteLength(w.serialized)};
}
type LessonRelease={seal:string;approval:LessonApproval;issued:Record<string,ReturnType<typeof lessonPin>>;
  held:Record<string,{reason:string;bytes:number}>};
function failedChild(db:DB,op:Op,rows:Job[],seal:string,approval:LessonApproval){
  const d=singleEvent(db,op.id,derivedKind) as Derived,j=rows.find(r=>r.id===contextChild);
  if(!d||digest(d)!==seal||!j||j.lane!=="D04"||j.state!=="held"||j.issue!=="invalid-output"||
    j.output!==null||j.token!==approval.token||!approval.receipt||!approval.finished||approval.seq!==d.pins.seq+7||
    op.stopped||op.id!==d.pins.op||op.plan!==d.pins.plan||op.source!==d.pins.source||
    op.revision!==d.pins.revision||d.pins.database!==databasePin(db)||
    d.pins.owner!==digest([op.owner,op.doc,op.md5,op.nonce,op.created])||
    d.pins.fence!==0||d.pins.fetches!==84||d.pins.published!==172||
    db.prepare("SELECT count(*) n FROM study_v7_attempt WHERE op=? AND task=?").get(op.id,j.id)?.n!==1)throw fail();
  const tail=db.prepare("SELECT kind,detail FROM study_v7_event WHERE op=? ORDER BY seq LIMIT 7 OFFSET ?").all(op.id,d.pins.seq);
  if(tail.map(e=>e.kind).join(",")!==[derivedKind,admittedKind,"claim","intent","fetch","persist","terminal"].join(",")||
    !JSON.parse(String(tail[6].detail)).held?.includes(contextChild))throw fail();
  const wire=childWire(db,op,j);
  const raw=originalTrace(db,{...op,finished:approval.finished},j,wire,false,approval.receipt);
  const {links}=envelope(raw),facts=wire.map.basis.facts;
  if(!Array.isArray(links)||links.length!==50||facts.length!==535)throw fail();
  let outside=0,single=0;
  for(const row of links){
    const ids:unknown=row?.facts;
    if(!Array.isArray(ids)||!ids.length||ids.some(n=>!Number.isSafeInteger(n)||n<1))throw fail();
    if(ids.some(n=>n>facts.length))outside++;
    else if(unique(ids.map(n=>facts[n-1].group)).length===1)single++;
  }
  if(outside!==38||single!==1)throw fail();
  return d;
}
function boundLesson(db:DB,op:Op,j:Job,wire:ReturnType<typeof packet>,release:LessonRelease){
  if(!lessonTask(spec(j))||j.plan!==op.plan||inputBudget(wire.serialized).reason||
    !Object.hasOwn(release.issued,j.id)||digest(lessonPin(wire))!==digest(release.issued[j.id]))throw fail();
  failedChild(db,op,jobs(db,op.id),release.seal,release.approval);
  if(j.state!=="ready"&&!db.prepare("SELECT 1 FROM study_v7_wire WHERE token=? AND binding=? AND payload=? AND bytes=?")
    .get(j.token,JSON.stringify(wire.map),wire.serialized,Buffer.byteLength(wire.serialized)))throw fail();
  const attempts=db.prepare("SELECT * FROM study_v7_attempt WHERE op=? AND task=?").all(op.id,j.id);
  if(j.tries!==Number(j.state==="intent")||attempts.some(a=>a.plan!==op.plan||a.fence!==op.fence||a.input!==wire.hash||
    (a.token===j.token&&j.state!=="ready"?a.status!==j.state||(a.intent!==null)!==(j.state==="intent"):
      a.intent!==null||a.ack!==null||a.status!=="unsent"||!a.ended)))throw fail();
}
export function releaseLessonSummaries7(pins:ContextPins,seal:string,approval:LessonApproval){
  return transaction7(db=>{
    const op=get7(db,pins.op),rows=jobs(db,op.id),source=source7(db,op);
    verify7(db,op.owner,source.identity.connectedAt!);
    const prior=singleEvent(db,op.id,lessonKind) as LessonRelease|undefined;
    const d=failedChild(db,op,rows,seal,approval);
    if(digest(d.pins)!==digest(pins))throw fail();
    if(prior){
      if(prior.seal!==seal||digest(prior.approval)!==digest(approval))throw fail();
      return [];
    }
    drained(db);
    checkPins(db,op,pins);
    if(op.seq!==approval.seq||op.finished!==approval.finished||
      db.prepare("SELECT count(*) n FROM study_v7_event WHERE op=?").get(op.id)?.n!==op.seq)throw fail();
    const plan=plan7(db,op.id,op.plan),tasks=pristine(db,op,rows,plan.tasks).filter(lessonTask);
    const previous=rows.find(r=>r.id==="Summary-8");
    if(!previous?.output||previous.state!=="done"||previous.plan!==op.plan||!JSON.parse(previous.output).summary?.length||
      tasks.length!==lessonIds.length||!lessonIds.every(id=>tasks.some(t=>t.id===id)))throw fail();
    const event:LessonRelease={seal,approval,issued:{},held:{}};
    for(const t of tasks){
      const root=t.deps[0],group=d.contexts[root]??context(rows.find(r=>r.id===root)!);
      if(!group?.facts.length||group.facts.some(f=>f.group!==t.scope))throw fail();
      const basis={...empty(),facts:group.facts,missing:group.missing};
      const wire=packet(source,t,basis,op.source),{reason,bytes}=inputBudget(wire.serialized);
      if(reason){event.held[t.id]={reason,bytes};continue}
      if(db.prepare("UPDATE study_v7_task SET state='waiting' WHERE op=? AND id=? AND state='held' AND issue='missing-group' AND token IS NULL AND tries=0")
        .run(op.id,t.id).changes!==1)throw fail();
      release(db,op,rows.find(r=>r.id===t.id)!,basis);
      event.issued[t.id]=lessonPin(wire);
    }
    const issued=Object.keys(event.issued);
    if(issued.length&&db.prepare("UPDATE study_v7_op SET finished=NULL WHERE id=? AND stopped=0 AND finished=? AND fence=? AND seq=?")
      .run(op.id,approval.finished,op.fence,approval.seq+issued.length).changes!==1)throw fail();
    event7(db,op.id,lessonKind,event);
    return issued;
  });
}

async function execute(c:Claim,infer:typeof studyInference){
  let sent=false,blocked="";
  const direct=spec(c.job).evidenceContract===5;
  const connection=direct?isolatedInferenceTransport():undefined;
  const abort=new AbortController();
  const timer=setInterval(()=>{
    try{transaction7(db=>{
      pinned(db,c,sent?"intent":"claimed");
      db.prepare("UPDATE study_v7_task SET lease=? WHERE token=?").run(Date.now()+lease,c.token);
    })}catch{abort.abort("claim-lost")}
  },10000);
  try{
    const transport:typeof fetch=async(input,init)=>{
      if(init?.body!==c.packet.serialized||sent)throw fail();
      blocked=transaction7(db=>intent7(db,c))??"";
      if(blocked)throw fail();
      sent=true;
      const start=Date.now();
      const response=fetch(input,init);
      try{
        transaction7(db=>{
          db.prepare("UPDATE study_v7_attempt SET ack=? WHERE token=?").run(Date.now(),c.token);
          event7(db,c.job.op,"fetch",{token:c.token,start});
        });
      }catch{
        // Fetch already started. Drain this very promise and persist its receipt.
        console.warn("Catalog v7 start acknowledgement pending reconciliation");
      }
      return response;
    };
    let raw:string|undefined,meta:ProviderObservation|undefined,error:StudyProviderError|undefined;
    try{
      const reply=await infer("nemotron",c.responseModel,c.packet.prompt,0,()=>{},transport,
        {signal:abort.signal,quality:true,nemotronOnly:true,exactBody:c.packet.serialized,task:spec(c.job),
          ...(connection?{authorDelivery:true,dispatcher:connection.dispatcher}:{})});
      ({raw,meta}=reply);
    }catch(cause){
      error=cause instanceof StudyProviderError?cause:undefined;
      raw=error?.incomplete;
      meta=error?.observation;
    }
    if(!sent){transaction7(db=>defer7(db,c,blocked||"pre-send"));return;}
    if(!direct){transaction7(db=>finish7(db,c,raw,meta,error));return;}
    const received=Date.now();
    transaction7(db=>captureDirect(db,c,raw,{meta,kind:error?.kind,retry:error?.retry},received));
    transaction7(db=>projectDirect(db,c));
  }finally{
    clearInterval(timer);
    if(connection){
      await connection.close();
      if(sent)transaction7(db=>{
        const at=Date.now();
        const proof={token:c.token,kind:"dedicated-dispatcher-closed",at};
        if(recordTransportClosure(db,c.token,at,JSON.stringify(proof)))event7(db,c.job.op,"transport-closed",proof);
      });
    }
  }
}
export async function tick7(){
  const claim=transaction7(db=>{
    recoverDirectDelivery(db);
    recover7(db,Date.now());
    const now=Date.now();
    reconcileTransport(db,now);
    if(!db.prepare("SELECT 1 FROM study_v7_op WHERE stopped=0 AND finished IS NULL LIMIT 1").get())return;
    const prior=previous("",now,now-now%86400000);
    if(admission(db,now,prior).reason)return;
    const c=claim7(db);
    if(!c)return;
    const why=inputBudget(c.packet.serialized,spec(c.job)).reason;
    if(why){defer7(db,c,why);return}
    return c;
  });
  if(claim)void execute(claim,studyInference).catch(()=>console.warn("Catalog v7 receipt pending reconciliation"));
  return !!claim;
}

type Slot={id:string;role:string;state:string;issue:string|null;question:string|null};
function slots(db:DB,id:string){
  return db.prepare("SELECT * FROM study_v7_slot WHERE op=? ORDER BY id").all(id) as Slot[];
}
export function grade7(db:DB,op:Op,question:string,attempt:string,choices:unknown,bank:string){
  const direct=plan7(db,op.id,op.plan).tasks[0]?.evidenceContract===5;
  const row=direct
    ? db.prepare("SELECT question FROM study_v7_direct_card WHERE op=? AND id=?").get(op.id,question)
    : slots(db,op.id).find(s=>s.id===question);
  if(!row?.question||bank!==op.plan)throw fail();
  const q=JSON.parse(String(row.question)) as Question;
  const key=q.options.filter(o=>o.correct).map(o=>o.id);
  const score=direct?scoreDirect(q,key,choices):scoreStudy(q,choices);
  if(score===null)throw fail();
  const selected=JSON.stringify([...(choices as string[])].sort());
  const result=db.prepare("INSERT OR IGNORE INTO study_v7_practice VALUES(?,?,?,?,?,?,?)")
    .run(op.id,attempt,question,selected,score,Date.now(),bank);
  if(!db.prepare("SELECT 1 FROM study_v7_practice WHERE op=? AND submission=? AND question=? AND choices=? AND bank=?")
    .get(op.id,attempt,question,selected,bank))throw fail();
  if(result.changes)event7(db,op.id,"answer",{question,attempt,score});
  const catalog=source7(db,op);
  return {score,explanation:q.explanation,key,
    reviews:q.options.map(o=>({id:o.id,rationale:o.rationale?.trim()?o.rationale:"",sources:o.sources,...(o.proofs?{proofs:o.proofs}:{})})),
    sources:catalog.blocks.filter(b=>q.evidence.includes(b.id)).map(b=>({...b,offset:b.from/Math.max(1,catalog.pages[b.page-1].length)}))};
}
function scoreDirect(q:Question,key:string[],choices:unknown){
  if(!q.gradable||!key.length||!Array.isArray(choices)||!choices.length||new Set(choices).size!==choices.length||
    choices.some(choice=>typeof choice!=="string"||!q.options.some(option=>option.id===choice)))return null;
  return Number(choices.length===key.length&&key.every(answer=>choices.includes(answer)));
}
export const cards7=(bank:Question[])=>bank.map(q=>({id:q.id,stem:q.stem,format:q.format,count:q.count,role:q.role,
  options:orderedOptions(q,"reader").map(({id,text})=>({id,text}))}));
// Render only complete, source-bound objects from a closed partial stream.
// This is a read projection. It never changes the receipt, result or job state.
function interruptedBook(db:DB,op:Op,job:Job|undefined){
  if(!op.finished||op.stopped||!job?.token||job.output||job.lane!=="Summary"||
     !["unknown","held"].includes(job.state)||job.issue!=="unreadable-author-output")return [];
  try{
    const receipt=db.prepare(`SELECT a.input,d.observed,r.raw,r.hash,w.binding,w.payload FROM study_v7_attempt a
      JOIN study_v7_delivery d USING(token) JOIN study_v7_receipt r USING(token) JOIN study_v7_wire w USING(token)
      WHERE a.op=? AND a.task=? AND a.token=? AND a.plan=? AND a.fence=? AND a.status=?
      AND d.op=a.op AND d.projected=1 AND r.late=0`).get(op.id,job.id,job.token,job.plan,op.fence,job.state);
    if(!receipt||typeof receipt.raw!=="string"||!receipt.raw)return [];
    const {meta,kind}=JSON.parse(String(receipt.observed)) as DirectObservation;
    if(meta?.status!==200||meta.modelIdentity!=="confirmed"||
       (kind!=="unknown"&&meta.finish!=="length")||digest([receipt.raw,meta])!==receipt.hash)return [];
    const wire=bound(db,op,job);
    if(wire.hash!==receipt.input||wire.serialized!==receipt.payload||
       JSON.stringify(wire.map)!==receipt.binding||wire.map.version!=="v7/5")return [];
    const prefix=summaryPrefix(receipt.raw);
    const result=decode(source7(db,op),wire.map,prefix);
    return (result.summary??[]).filter(p=>p.sources.length>0);
  }catch{return []}
}
export function view7(db:DB,op:Op,journal=false){
  const c=source7(db,op),plan=plan7(db,op.id,op.plan),rows=jobs(db,op.id),all=slots(db,op.id);
  const layers=rows.map(j=>({id:j.id,phase:j.lane,state:j.state,reason:j.issue,ready:j.ready,tries:j.tries}));
  const attempts=()=>db.prepare("SELECT a.*,w.bytes FROM study_v7_attempt a JOIN study_v7_wire w USING(token) WHERE op=? ORDER BY a.rowid").all(op.id);
  const held=all.filter(s=>s.state==="held").map(s=>({id:s.id,reason:s.issue}));
  const derived=singleEvent(db,op.id,derivedKind) as Derived|undefined;
  const release=derived?singleEvent(db,op.id,releasedKind):undefined;
  const lessons=derived?singleEvent(db,op.id,lessonKind):undefined;
  const continuation=derived?{...(lessons?{lessonsReleased:true,lessonHolds:lessons.held}:{}),originalFinished:derived.pins.finished,originalSequence:derived.pins.seq,
    originalState:"partial",child:rows.find(j=>j.id===contextChild)?.state,released:!!release,held:release?.held}:undefined;
  if(plan.source!==op.source||plan.kind!==undefined&&plan.kind!==op.kind)throw fail();
  const now=Date.now();
  let scheduler;
  if(plan.authoring&&!op.stopped&&!op.finished&&rows.some(j=>j.state==="ready")){
    try{scheduler=admission(db,now,previous(op.owner,now,now-now%86400000))}
    catch{scheduler={reason:"handover-unresolved",message:"Chưa đọc được hạn mức. Bạn vẫn có thể học phần đã lưu."}}
  }
  const readOnly=!plan.authoring;
  const common={kind:op.kind,authoring:plan.authoring,readOnly,scheduler,...(continuation?{continuation}:{}),id:op.id,sequence:op.seq,started:op.created,finished:op.finished,layers,heldIds:held,bankRevision:op.plan,
    sourceRevision:op.md5,driveRevision:op.revision,protocol:v7Protocol};
  const direct=plan.tasks[0]?.evidenceContract===5;
  const stored=direct?directCards(db,op.id):[];
  const fenced=plan.authoring?fencedCards(db,op,c,plan):[];
  const delivered=[...stored,...fenced];
  const displayCount=direct?all.filter(s=>s.state==="published").length:0;
  const variants=new Map(all.filter(s=>s.issue==="conflicting-author-versions"||s.issue==="repeated-author-id")
    .map(s=>[s.id,s.issue]));
  const delivery=direct?{
    ...(op.kind==="quiz"?{gradableAssigned:gradableSlots(plan.tasks.flatMap(t=>t.ids),all,stored)}:{}),
    ...(plan.quizEdition==="standalone-3"||plan.quizEdition==="standalone-4"?{limitedPackets:Number(db.prepare(`SELECT count(*) n FROM study_v7_event
      WHERE op=? AND kind='intent' AND json_extract(detail,'$.lane') IN ('Q03','Q05')
      AND (json_extract(detail,'$.coverage.omittedFacts')>0 OR json_extract(detail,'$.coverage.omittedLinks')>coalesce(json_extract(detail,'$.coverage.excludedLinks'),0))`).get(op.id)!.n)}:{}),
    assigned:plan.target,received:Number(db.prepare(`SELECT coalesce(sum(json_extract(detail,'$.received')),0) n
      FROM study_v7_event WHERE op=? AND kind='persist'`).get(op.id)!.n),
    saved:stored.length,visible:delivered.length,visibleAssigned:displayCount,
    ...(plan.authoring?{fenced:fenced.length,readable:delivered.length}:{}),
    gradable:delivered.filter(row=>row.question.gradable).length,
    extra:delivered.filter(row=>!row.slot).length,
    modelNotConfirmed:Number(db.prepare(`SELECT count(*) n FROM study_v7_delivery WHERE op=?
      AND json_extract(observed,'$.meta.modelIdentity')='unrecognized'`).get(op.id)!.n),
  }:undefined;
  if(journal)return {...common,plan,attempts:attempts(),
    ...(delivery?{delivery,cards:delivered.map(({id,slot,question},index)=>({id,slot,gradable:!!question.gradable,
      ...(plan.authoring?{fenced:index>=stored.length,occurrence:(question as Question&{occurrence?:unknown}).occurrence}:{})}))}:{}),
    transportClosure:db.prepare("SELECT c.token,c.at,c.evidence FROM study_v7_transport_close c JOIN study_v7_attempt a USING(token) WHERE a.op=?").all(op.id),
    slots:db.prepare("SELECT id,role,batch,state,revision,issue FROM study_v7_slot WHERE op=? ORDER BY id").all(op.id),
    receipts:db.prepare("SELECT r.token,r.at,r.hash,r.late FROM study_v7_receipt r JOIN study_v7_attempt a USING(token) WHERE a.op=?").all(op.id),
    timeline:db.prepare("SELECT * FROM study_v7_event WHERE op=? ORDER BY seq").all(op.id),
    scopes:c.regions,coverage:rows.filter(j=>j.lane==="D03").map(j=>{const extra=derived?.contexts[j.id];
      const ctx=extra??context(j);return {id:j.id,...(extra?{derived:true}:{}),read:ctx?.read,used:ctx?.used,gaps:ctx?.gaps,disputed:ctx?.disputed,missing:ctx?.missing}})};
  const bank=direct?delivered.map(row=>row.question):all.flatMap(s=>s.question?[JSON.parse(s.question) as Question]:[]);
  const pages=new Map(c.blocks.map(b=>[b.id,b.page]));
  const compactSummary=rows.find(j=>j.id===compactSummaryChild);
  const parts=rows.filter(j=>j.lane==="Summary"&&!(compactSummary?.state==="done"&&j.id==="Summary-book"));
  const summary=parts.flatMap(j=>((JSON.parse(j.output??"{}") as Publication).summary??[]).map(s=>({
    text:s.text,pages:unique(s.sources.map(id=>pages.get(id)))})));
  const recovered=direct?interruptedBook(db,op,compactSummary??parts.find(j=>j.id==="Summary-book"))
    .map(s=>({text:s.text,pages:unique(s.sources.flatMap(id=>pages.get(id)??[]))})):[];
  const gaps=c.blocks.some(b=>["missing-text","uncertain","table-unresolved","figure"].includes(b.kind))||
    rows.some(j=>context(j)?.gaps.length||context(j)?.missing.length);
  const repairs=all.filter(s=>s.state==="repair").length;
  const modelHold=singleEvent(db,op.id,providerIdentityHold);
  const running=rows.some(j=>j.state==="claimed"||j.state==="intent"||!modelHold&&j.state==="ready");
  const partial=held.length||gaps||rows.some(j=>j.state!=="done"||plan.authoring&&!!j.issue);
  const available=bank.length||summary.length;
  const cards=cards7(bank);
  const questions=direct?cards.map((card,index)=>{
    const {question,slot}=delivered[index];
    return {...card,gradable:!!question.gradable,extra:!slot,authorId:question.authorId,
      ...(plan.authoring?{slot,fenced:index>=stored.length,
        gradeReason:index>=stored.length?"Phản hồi sau khi khóa lượt, chỉ xem.":question.gradable?undefined:"Thiếu lựa chọn hoặc khóa rõ ràng."}:{}),
      ...(op.kind==="quiz"?{sourceWarningIds:sourceWarnings(question.options),variant:slot?variants.get(slot):undefined}:{}),
      hasSource:question.options.length>0&&question.options.every(option=>option.sources.length>0&&
        !(option as {unmappedSources?:boolean}).unmappedSources),
      ...(question.gradable?{}:{explanation:question.explanation,
        rationales:question.options.filter(option=>option.rationale?.trim()).map(({id,rationale})=>({id,rationale})),
        pages:unique(question.evidence.flatMap(id=>pages.get(id)??[]))})};
  }):cards;
  const canCompactSummary=direct&&!op.stopped&&!!op.finished&&!compactSummary&&
    rows.some(j=>j.id==="Summary-book"&&j.issue==="input-overflow")&&!!unsentBook(db,op);
  return {...common,state:op.stopped?"stopped":running?"running":partial?available?"partial":"held":"ready",
    providerIdentityHold:!!modelHold,
    canContinue:!readOnly&&!op.stopped&&!modelHold&&rows.some(j=>j.state==="paused"),
    canCompactSummary:!readOnly&&canCompactSummary,
    canStop:!readOnly&&!op.stopped&&(running||!!modelHold||rows.some(j=>j.state==="paused")),
    canAddQuiz:false,mechanical:true,questions,summary,...(delivery?{delivery}:{}),
    ...(recovered.length?{recoveredBook:recovered}:{}),
    studyProducts:{quiz:!plan.target?"not-requested":(direct?displayCount:bank.length)===plan.target?"available":bank.length?"partial":running?"pending":"held",
      summary:!parts.length?"not-requested":summary.length?parts.every(j=>j.state==="done")&&!gaps?"available":"partial":running?"pending":"held"},
    quality:{allocation:{target:plan.target},published:direct?displayCount:bank.length,approved:0,repair:repairs,review:0,held:held.length,
      pending:plan.target-(direct?displayCount:bank.length)-held.length-repairs,roles:Object.entries(plan.counts).map(([role,target])=>({role,target,
        published:direct?all.filter(row=>row.role===role&&row.state==="published").length:bank.filter(q=>q.role===role).length,approved:0}))},
    history:db.prepare("SELECT question,score,at FROM study_v7_practice WHERE op=? ORDER BY at DESC").all(op.id)};
}

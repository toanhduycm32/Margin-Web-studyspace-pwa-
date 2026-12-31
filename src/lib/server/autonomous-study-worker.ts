import { buildStudyPrompt, normalizeStudyOutput, mechanicalPool, blindSpecs, roles, type Lesson, type Question } from "./autonomous-study-design";
import { createHash } from "node:crypto";
import { modelBody, qualityModelBody, studyInference, StudyProviderError, type Role } from "./autonomous-study-provider";
import { addTask, AdmissionWait, claimStudyTasks, markStudySend, operation, resolveStudyTask, studyEnabled,
  renewStudyClaim, studyTransaction, tasks, type Claim } from "./autonomous-study-store";
import { event } from "./section-quiz-runtime-store";
import { catalogExpansion, catalogPrompt, catalogResult, validatedLinks } from "./catalog-study";
import { mechanicalQualityWireVersion, openWireAddresses, qualityPrompt, qualityWireVersion, strictQualityWireVersion } from "./catalog-study-prompts";
import { array, asRecord, authorResults, completePrefixRows, reviewResults, sourceLessons } from "./catalog-study-quality";
import { saveAuthorDecisions, saveReviewerDecisions } from "./catalog-study-lifecycle";
import type { Evidence, StudySource } from "./autonomous-study-source";
import { mechanicalStudyDelivery, nemotronOnlyRuntime, nemotronResponseModel, nemotronStudyProfile } from "./nemotron-study-profile";

function qualityOutput(spec: Claim["spec"], source: StudySource, evidence: Evidence[], result: Record<string,unknown>,
  previous: Record<string,unknown>) {
  const allowed=new Set(evidence.map(anchor=>anchor.id));
  const more=array(result.needs);
  if(["organize","integrate"].includes(spec.phase)&&more.length&&
     (spec.primary?.length||more.some(id=>typeof id!=="string"||!spec.sections.includes(id))))throw Error("invalid-context-request");
  if (spec.phase==="organize") {
    if (!Array.isArray(result.groups) && !Array.isArray(result.needs)) throw Error("organization-contract");
    return result;
  }
  if (spec.phase==="group") {
    const intact=spec.mechanical&&Array.isArray(result.items)?result.items.flatMap(item=>sourceLessons([item],allowed)??[]):null;
    const facts=intact?.length?intact:sourceLessons(result.items,allowed);
    const read=array(result.read).filter((id):id is string => typeof id==="string"&&allowed.has(id));
    const bounded=!!spec.anchorIds||spec.id.endsWith(":integrated");
    const completeBoundedFacts=spec.strictOutput&&bounded&&facts&&new Set(read).size===allowed.size;
    if (Array.isArray(result.parts)&&!completeBoundedFacts) {
      const parts=result.parts.map(asRecord);
      const ids=parts.flatMap(part=>array(part.sources));
      if (spec.anchorIds || spec.id.endsWith(":integrated") || parts.length<2 || parts.some(part=>!array(part.sources).length) ||
          ids.length!==allowed.size || new Set(ids).size!==ids.length || ids.some(id=>typeof id!=="string"||!allowed.has(id)))
        throw Error("knowledge-partition-contract");
      return {id:spec.knowledgeGroup,parts};
    }
    if(!facts&&spec.mechanical&&!bounded&&Array.isArray(result.items)&&result.items.length){
      const sections=source.sections.filter(section=>spec.sections.includes(section.key));
      const parts=sections.map(section=>({title:section.title,sources:section.anchors.map(anchor=>anchor.id).filter(id=>allowed.has(id))}))
        .filter(part=>part.sources.length);
      const addresses=parts.flatMap(part=>part.sources);
      if(parts.length>1&&addresses.length===allowed.size&&new Set(addresses).size===allowed.size)
        return {id:spec.knowledgeGroup,parts,partitionReason:"invalid-fact-addresses"};
    }
    if (!facts) throw Error("knowledge-without-source");
    const used=[...new Set(facts.flatMap(item=>item.sources))];
    const seen=new Set([...read,...used]);
    return {id:spec.knowledgeGroup,primary:spec.sections,facts,read:[...seen],used,
      gaps:[...allowed].filter(id=>!seen.has(id)),uncertain:result.uncertain??[]};
  }
  if (spec.phase==="integrate") {
    if (!Array.isArray(result.links) && !Array.isArray(result.needs)) throw Error("links-contract");
    const primary=new Map<string,Set<string>>();
    for(const dependency of Object.values(previous).map(asRecord)){
      if(typeof dependency.id!=="string"||!Array.isArray(dependency.primary))continue;
      const members=new Set(dependency.primary);
      primary.set(dependency.id,new Set(source.sections.filter(section=>members.has(section.key)).flatMap(section=>section.anchors.map(anchor=>anchor.id))));
    }
    const links=array(result.links),invalidLinks:number[]=[];
    const retained=links.filter((input,index)=>{
      const row=asRecord(input),groupIds=array(row.groups),refs=array(row.sources);
      const valid=groupIds.length===2 && new Set(groupIds).size===2 && typeof row.text==="string" && row.text.trim() &&
        typeof row.condition==="string" && row.condition.trim() && refs.length>0 &&
        refs.every(id=>typeof id==="string"&&allowed.has(id)) &&
        groupIds.every(id=>typeof id==="string"&&refs.some(ref=>typeof ref==="string"&&primary.get(id)?.has(ref)));
      if(!valid)invalidLinks.push(index);
      return valid;
    });
    if(links.length>0&&!retained.length&&!more.length)throw Error("links-source-contract");
    return {...result,links:retained,invalidLinks};
  }
  if (spec.phase==="summary") {
    const output=spec.mechanical&&Array.isArray(result.items)?result.items.flatMap(item=>sourceLessons([item],allowed)??[]):
      sourceLessons(result.items,allowed);
    if (!output?.length) throw Error("summary-without-source");
    return output;
  }
  throw Error("quality-stage-contract");
}

async function executeStudyTask(claim: Claim, inference: typeof studyInference) {
  const {spec}=claim;
  const controller=spec.workflow&&spec.model?new AbortController():undefined;
  const heartbeat=controller?setInterval(()=>{
    try{
      const state=renewStudyClaim(claim);
      if(state!=="active")controller.abort(state);
    }catch{
      controller.abort("claim-lost");
    }
  },5000):undefined;
  heartbeat?.unref();
  let response: Awaited<ReturnType<typeof studyInference>> | undefined;
  let receivedEvidence: Evidence[] = [];
  let addresses: string[] = [];
  let sourceGroups: ReadonlyMap<string,string> | undefined;
  const promptRevision = spec.mechanical?mechanicalQualityWireVersion:spec.strictOutput?strictQualityWireVersion:qualityWireVersion;
  try {
    if(spec.phase==="summary"&&spec.strictOutput&&!spec.model){
      studyTransaction(db=>{
        const rows = new Map(tasks(db,claim.op).map(row => [row.id,row]));
        const lessons = spec.deps.flatMap(id => {
          const part = rows.get(id);
          return part?.spec.summaryPart && part.state==="done" && part.output ? JSON.parse(part.output) as Lesson[] : [];
        });
        resolveStudyTask(db,claim,lessons.length?{state:"done",output:lessons}:{state:"failed",error:"summary-parts-unavailable"});
      });
      return;
    }
    if(spec.phase==="quality-group"){
      studyTransaction(db=>{
        const result=tasks(db,claim.op).find(task=>task.id===spec.deps[0]);
        if (!result?.output) throw Error("quality-group-missing");
        resolveStudyTask(db,claim,{state:"done",output:JSON.parse(result.output)});
      });
      return;
    }
    if(spec.phase==="catalog-seal"||spec.phase==="group-join"||spec.phase==="links-seal"){
      studyTransaction(db=>{
        const op=operation(db,claim.op),records=tasks(db,claim.op);
        const previous=Object.fromEntries(records.filter(t=>spec.deps.includes(t.id)&&t.state==="done")
          .map(t=>[t.id,JSON.parse(t.output!)]));
        const candidates=records.filter(t=>roles.includes(t.spec.phase as Role));
        const writers=[...new Map(candidates.map(t=>[t.id.replace(/-r1$/,""),t.id])).values()];
        const {output,added}=catalogExpansion(op.source,op.kind,op.pins.available!,spec,previous,writers,candidates);
        if(!resolveStudyTask(db,claim,{state:"done",output}))return;
        for(const next of added)addTask(db,op.id,next);
        if(spec.phase==="links-seal"&&op.kind==="summary"&&!records.some(t=>t.spec.phase==="summary"))
          db.prepare("UPDATE study_v3_op SET finished=? WHERE id=? AND finished IS NULL").run(Date.now(),op.id);
      });
      return;
    }
    if (spec.phase==="pool" || spec.phase==="bank") {
      studyTransaction(db=>{
        const op=operation(db,claim.op);
        const records=tasks(db,claim.op);
        if (spec.phase==="pool") {
          const writers=records.filter(r=>spec.deps.includes(r.id)&&roles.includes(r.spec.phase as Role));
          const pool=mechanicalPool(op.source,writers.filter(r=>r.state==="done")
            .map(r=>({spec:r.spec,output:JSON.parse(r.output!)})));
          pool.held.push(...writers.filter(w=>w.state!=="done").map(w=>({id:w.id,reason:"task-"+w.state})));
          if (!resolveStudyTask(db,claim,{state:"done",output:pool})) return;
          // Each additional batch reads this same saved pool and may finish independently.
          const checked=new Map(records.filter(t=>t.spec.phase==="blind").flatMap(t=>(t.spec.items??[])
            .map(q=>[q.id,JSON.stringify(q)] as const)));
          const batches=blindSpecs(pool.questions.filter(q=>checked.get(q.id)!==JSON.stringify(q)),
            spec.sections,op.pins.available,spec.id,spec.workflow);
          for (const item of batches) addTask(db,op.id,item);
          addTask(db,op.id,{id:spec.id.replace(/^pool/,"bank"),phase:"bank",sections:spec.sections,workflow:spec.workflow,
            deps:[spec.id,...batches.map(s=>s.id)]});
          event(db,op.owner,op.id,"study_mechanical_and_duplicates",claim.token,pool.held.length);
          return;
        }
        const pool=records.find(t=>t.id===spec.deps[0]);
        if (!pool?.output) throw Error("pool-missing");
        const data=JSON.parse(pool.output) as ReturnType<typeof mechanicalPool>;
        const passes=new Map(records.filter(t=>t.spec.phase==="blind"&&t.state==="done").flatMap(t=>
          (JSON.parse(t.output!) as {id:string;passed:boolean}[]).filter(a=>a.passed)
            .map(a=>[a.id,JSON.stringify(t.spec.items?.find(q=>q.id===a.id))] as const)));
        const bank=data.questions.filter(q=>passes.get(q.id)===JSON.stringify(q));
        const held=[...data.held,...data.questions.filter(q=>passes.get(q.id)!==JSON.stringify(q)).map(q=>({id:q.id,reason:"blind-unverified"}))];
        if (!resolveStudyTask(db,claim,{state:"done",output:{questions:bank.length,held:held.length}})) return;
        db.prepare("UPDATE study_v3_op SET bank=?,held=?,finished=? WHERE id=? AND finished IS NULL")
          .run(JSON.stringify(bank),JSON.stringify(held),Date.now(),claim.op);
        event(db,op.owner,op.id,"study_bank_saved",claim.token,bank.length);
      });
      return;
    }
    if (!spec.model) throw Error("unassigned-model");
    const {op,previous,prior,priorInputs}=studyTransaction(db=>{
      const saved=tasks(db,claim.op);
      const inputs=(deps:string[])=>Object.fromEntries(saved.filter(t=>deps.includes(t.id)&&t.state==="done")
        .map(t=>[t.id,JSON.parse(t.output!)]));
      const prior=spec.previousTask?saved.find(row=>row.id===spec.previousTask&&row.state==="done"):undefined;
      const op=operation(db,claim.op);
      if(spec.strictOutput&&(spec.phase==="Q03"||spec.phase==="Q05")){
        const groupBySection=new Map(saved.flatMap(row=>{
          const group=row.spec.knowledgeGroup;
          return spec.deps.includes(row.id)&&row.state==="done"&&row.spec.phase==="quality-group"&&group?
            row.spec.sections.map(key=>[key,group] as const):[];
        }));
        sourceGroups=new Map(op.source.sections.flatMap(section=>{
          const group=groupBySection.get(section.key);
          return group ? section.anchors.map(anchor=>[anchor.id,group] as const) : [];
        }));
      }
      return {op,previous:inputs(spec.deps),prior,priorInputs:inputs(prior?.spec.deps??[])};
    });
    const quality=spec.workflow==="catalog-v5";
    const nemotron = op.source.profile === nemotronStudyProfile;
    if(op.source.delivery===mechanicalStudyDelivery&&(!spec.mechanical||spec.phase==="review"||spec.phase==="blind"))
      throw Error("review-outside-delivery");
    if ((nemotron || nemotronOnlyRuntime()) &&
        (!nemotron || !spec.strictOutput || !quality || spec.model !== "nemotron" || op.pins.nemotron !== nemotronResponseModel))
      throw Error("unqualified-model");
    const qualityInput=quality?qualityPrompt(op.source,spec,previous,sourceGroups):undefined;
    const {evidence,prompt}=qualityInput??(spec.workflow&&spec.phase!=="blind"?
      catalogPrompt(op.source,spec,previous):buildStudyPrompt(op.source,spec,previous));
    receivedEvidence=evidence;
    addresses=qualityInput?.wireAddresses??[];
    if(prior&&catalogPrompt(op.source,prior.spec,priorInputs).prompt===prompt){
      studyTransaction(db=>{
        if(!resolveStudyTask(db,claim,{state:"done",output:JSON.parse(prior.output!)}))return;
        if(spec.phase==="summary"&&op.kind==="summary")
          db.prepare("UPDATE study_v3_op SET finished=? WHERE id=? AND finished IS NULL").run(Date.now(),op.id);
        event(db,op.owner,op.id,"study_unchanged_dependency_reused",claim.token);
      });
      return;
    }
    const tokens=spec.workflow?(spec.phase==="blind"?11_000:spec.phase==="organize"?6500:spec.phase==="group"?6500:8500):
      spec.phase==="blind"?5000:spec.phase==="Q03"||spec.phase==="Q05"?8500:spec.phase==="summary"?8000:spec.recovery?5900:4400;
    if (quality && !spec.strictOutput && Buffer.byteLength(prompt,"utf8")>8*1024*1024) throw Error("input-resource-bound");
    const wire=quality?qualityModelBody(spec.model,prompt):modelBody(spec.model,prompt,tokens);
    const digest=spec.workflow?createHash("sha256").update(JSON.stringify(wire)).digest("hex"):undefined;
    response=await inference(spec.model,op.pins[spec.model],prompt,tokens,()=>markStudySend(claim,digest,addresses),undefined,
      controller?{signal:controller.signal,quality,nemotronOnly:nemotron}:undefined);
    if(quality){
      const result=openWireAddresses(response.result,addresses,!!spec.strictOutput,!!spec.mechanical);
      const authored=spec.quality?.role&&spec.phase!=="review"?authorResults(spec,evidence,result,sourceGroups):undefined;
      const reviewed=spec.phase==="review"?reviewResults(spec.items??[],result,evidence,spec.strictOutput?spec.quality?.revisions:undefined):undefined;
      const output=authored??reviewed??qualityOutput(spec,op.source,evidence,result,previous);
      const partialSummary=spec.mechanical&&spec.summaryPart&&Array.isArray(output)&&
        Array.isArray(result.items)&&output.length<result.items.length;
      studyTransaction(db=>{
        if(db.prepare("SELECT 1 FROM study_v4_stop WHERE op=?").get(op.id)){
          resolveStudyTask(db,claim,{state:"failed",error:"user-stop-after-response",observed:response?.meta,rejectedBody:response?.result});
          return;
        }
        if(!resolveStudyTask(db,claim,{state:"done",output,error:partialSummary?"summary-partial-source":undefined,
          observed:{...response!.meta,promptRevision}}))return;
        db.prepare("INSERT INTO study_v5_response VALUES(?,?,?,?,?)")
          .run(op.id,claim.token,spec.id,JSON.stringify(response!.result),Date.now());
        if(!spec.strictOutput)db.prepare("INSERT INTO study_v5_wire_map VALUES(?,?,?)").run(op.id,claim.token,JSON.stringify(addresses));
        if(authored)saveAuthorDecisions(db,op,claim,authored);
        if(reviewed)saveReviewerDecisions(db,op,claim,reviewed);
      });
      return;
    }
    const output=spec.workflow&&spec.phase==="integrate"?validatedLinks(op.source,evidence,response.result,previous):
      spec.workflow&&(spec.phase==="organize"||spec.phase==="group")?catalogResult(spec,evidence,response.result):
      normalizeStudyOutput(op.source,spec,evidence,response.result);
    studyTransaction(db=>{
      const rejectedBody=spec.workflow&&spec.phase==="integrate"&&Array.isArray(output)&&
        Array.isArray(response?.result.links)&&response.result.links.length>output.length?response.result:undefined;
      if (!resolveStudyTask(db,claim,{state:"done",output,observed:response?.meta,rejectedBody})) return;
      if (spec.phase==="summary" && op.kind==="summary") {
        db.prepare("UPDATE study_v3_op SET finished=? WHERE id=? AND finished IS NULL").run(Date.now(),op.id);
      }
    });
  } catch (error) {
    studyTransaction(db=>{
      if (error instanceof AdmissionWait) return resolveStudyTask(db,claim,{state:"queued",ready:error.ready,error:"rate-window"});
      if (error instanceof StudyProviderError) {
        const observed = error.observation && (spec.workflow === "catalog-v5" ? {...error.observation,promptRevision} : error.observation);
        if(spec.workflow==="catalog-v5"&&db.prepare("SELECT 1 FROM study_v4_stop WHERE op=?").get(claim.op))
          return resolveStudyTask(db,claim,{state:"failed",error:"user-stop-after-response",observed,
            rejectedBody:error.incomplete===undefined?undefined:{rawContent:error.incomplete}});
        const confirmedMalformed = spec.strictOutput && error.kind === "contract" && observed?.status === 200 &&
          observed.finish === "stop" && observed.returned === nemotronResponseModel;
        if(spec.workflow==="catalog-v5"&&(error.kind==="truncated"||confirmedMalformed)&&error.incomplete!==undefined &&
            (spec.quality?.role||spec.phase==="review")){
          const review=spec.phase==="review";
          const tail:{id?:string}={};
          const items=completePrefixRows(error.incomplete,review?"decisions":"items",!!spec.strictOutput,spec.mechanical?tail:undefined);
          const wire=openWireAddresses(review?{decisions:items}:{items},addresses,!!spec.strictOutput,!!spec.mechanical);
          const reviewed=review?reviewResults(spec.items??[],wire,receivedEvidence,spec.strictOutput?spec.quality?.revisions:undefined):undefined;
          const authored=spec.quality?.role&&!review?authorResults(spec,receivedEvidence,wire,sourceGroups).map(outcome=>
            tail.id===outcome.id&&(outcome.raw||outcome.problem==="conflicting-id")?{id:outcome.id,problem:"incomplete-duplicate"}:outcome):undefined;
          if(!resolveStudyTask(db,claim,{state:"failed",error:error.kind,output:authored??reviewed,
            observed,
            rejectedBody:{partialContent:error.incomplete,completeRows:items.length,unfinishedId:tail.id}}))return;
          if(!spec.strictOutput)db.prepare("INSERT INTO study_v5_wire_map VALUES(?,?,?)").run(claim.op,claim.token,JSON.stringify(addresses));
          const op=operation(db,claim.op);
          if(!db.prepare("SELECT 1 FROM study_v4_stop WHERE op=?").get(op.id)){
            if(reviewed)saveReviewerDecisions(db,op,claim,reviewed);
            if(authored)saveAuthorDecisions(db,op,claim,authored);
          }
          return;
        }
        const throttled=error.kind==="throttled" && claim.tries<(spec.workflow?1:2);
        return resolveStudyTask(db,claim,{state:throttled?"queued":error.kind==="unknown"?"unknown":"failed",
          observed,error:error.observation?.network==="user-stop"?"user-stop-after-send":error.kind,
          rejectedBody:spec.workflow==="catalog-v5"&&error.incomplete!==undefined?{rawContent:error.incomplete}:undefined,
          ready:Date.now()+error.retry,retry:error.retry});
      }
      // A local contract error after a complete, observed response stays terminal.
      return resolveStudyTask(db,claim,{state:"failed",error:error instanceof Error && /^[a-z-]{1,40}$/.test(error.message) ?
        error.message : "runtime",observed:response&&(spec.workflow==="catalog-v5"?{...response.meta,promptRevision}:response.meta),rejectedBody:response?.result});
    });
  } finally {clearInterval(heartbeat);}
}

export async function tickAutonomousStudy(inference = studyInference, background=false) {
  if (!studyEnabled()) return false;
  const offers=studyTransaction(db=>claimStudyTasks(db));
  const execution=Promise.all(offers.map(offer=>executeStudyTask(offer,inference)));
  if(background)void execution.catch(()=>console.warn("Margin study step did not save a terminal result."));
  else await execution;
  return offers.length>0;
}

export function scoreStudy(question:Question, selection:unknown) {
  if (!Array.isArray(selection)||selection.length<1||selection.length>4||new Set(selection).size!==selection.length||
      selection.some(s=>typeof s!=="string"||!question.options.some(o=>o.id===s))||
      (question.format==="single_best" && selection.length!==1) ||
      (question.format==="select_n" && selection.length!==question.count)) return null;
  const key=question.options.filter(o=>o.correct).map(o=>o.id);
  return Number(key.length===selection.length && key.every(id=>selection.includes(id)));
}

import type { DatabaseSync } from "node:sqlite";
import type { Question, Spec } from "./autonomous-study-design";
import { models, type Model, type Role } from "./autonomous-study-provider";
import type { Operation, StudyTask } from "./autonomous-study-store";
import { event } from "./section-quiz-runtime-store";
import { mechanicalStudyDelivery, nemotronStudyProfile } from "./nemotron-study-profile";
import { apportion, array, asRecord, exactQuestionSignature, qualityRoles, qualityRouting,
  questionAllocation, questionIds, type AuthorResult, type QualityDecision, type QuestionAllocation } from "./catalog-study-quality";

type State = "planned"|"assigned"|"repair"|"review"|"approved"|"published"|"held";
type Slot = { id:string; role:Role; state:State; revision:number; authorTask:string|null; activeTask:string|null;
  questionBody:string|null; issue:string|null; rawBody:string|null; reviewTry:number };
type Group = { id:string; title:string; primary:string[]; related:string[]; reason:string };
type Add = (spec:Spec) => void;

const canonical = (value: unknown) => JSON.stringify(value);
const end = (state: StudyTask["state"]) => ["done", "failed", "unknown"].includes(state);
const sections = (op: Operation) => op.source.sections.map(section => section.key);
const slotRows = (db: DatabaseSync, id: string) => db.prepare("SELECT * FROM study_v5_slot WHERE op=? ORDER BY id").all(id) as Slot[];
export const qualityModels = ["nemotron", "qwen", "glm"] as const;

export function createQualityTables(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS study_v5_plan(op TEXT PRIMARY KEY,allocation TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS study_v5_slot(op TEXT NOT NULL,id TEXT NOT NULL,role TEXT NOT NULL,state TEXT NOT NULL,
      revision INTEGER NOT NULL DEFAULT 0,authorTask TEXT,activeTask TEXT,questionBody TEXT,issue TEXT,rawBody TEXT,
      reviewTry INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(op,id));
    CREATE TABLE IF NOT EXISTS study_v5_response(op TEXT NOT NULL,token TEXT NOT NULL,task TEXT NOT NULL,
      body TEXT NOT NULL,at INTEGER NOT NULL,PRIMARY KEY(op,token));
    CREATE TABLE IF NOT EXISTS study_v5_wire_map(op TEXT NOT NULL,token TEXT NOT NULL,addresses TEXT NOT NULL,PRIMARY KEY(op,token));
    CREATE TABLE IF NOT EXISTS study_v5_history(op TEXT NOT NULL,id TEXT NOT NULL,revision INTEGER NOT NULL,
      token TEXT NOT NULL,decision TEXT NOT NULL,at INTEGER NOT NULL,PRIMARY KEY(op,id,token));`);
}

export function qualitySpec(op: Operation, id: string, phase: Spec["phase"], keys: string[], deps: string[], more: Partial<Spec> = {}): Spec {
  const lane = phase as keyof typeof qualityRouting;
  const preferred = qualityRouting[lane];
  const available = op.pins.available ?? [];
  if (op.source.profile === nemotronStudyProfile) {
    if (!available.includes("nemotron")) throw Error("unqualified-model");
    return {id,phase,sections:keys,deps,...more,model:"nemotron",workflow:"catalog-v5",strictOutput:true,
      ...(op.source.delivery===mechanicalStudyDelivery?{mechanical:true}:{})};
  }
  const model = available.includes(preferred) ? preferred : available.find(value => qualityModels.some(m => m === value));
  if (!model && !more.model) throw Error("unqualified-model");
  return { id, phase, sections:keys, deps, model, workflow:"catalog-v5", ...more };
}

export function seedQuality(db: DatabaseSync, op: Operation, add: Add) {
  const allocation = questionAllocation(op.source, op.kind);
  db.prepare("INSERT INTO study_v5_plan VALUES(?,?) ON CONFLICT(op) DO UPDATE SET allocation=excluded.allocation")
    .run(op.id, canonical(allocation));
  for (const role of qualityRoles) for (const id of questionIds(role, allocation.counts[role]))
    db.prepare("INSERT INTO study_v5_slot(op,id,role,state) VALUES(?,?,?,'planned')").run(op.id,id,role);
  event(db,op.owner,op.id,"study_question_allocation",allocation.version+":"+op.kind,allocation.target);
  add(qualitySpec(op,"D02","organize",sections(op),[]));
  const owners = op.source.sections.map(s => ({id:s.key,keys:[s.key],weight:Math.sqrt(s.anchors.length)}));
  assignAuthors(db,op,"Q01",owners,[],add);
}

function batches<T>(items: T[], limit: number) {
  const result: T[][] = [];
  for (let index = 0; index < items.length; index += limit) result.push(items.slice(index,index+limit));
  return result;
}

function assignAuthors(db: DatabaseSync, op: Operation, role: Role, owners: {id:string;keys:string[];weight:number;deps?:string[]}[], deps:string[], add: Add) {
  const pending = slotRows(db,op.id).filter(slot => slot.role === role && slot.state === "planned");
  const counts = apportion(pending.length,owners.map(owner => owner.weight));
  let offset = 0;
  for (const [index, owner] of owners.entries()) {
    const count = counts[index];
    const assigned = pending.slice(offset,offset+count);
    offset += count;
    const limit = op.source.profile === nemotronStudyProfile && (role === "Q03" || role === "Q05") ? 8 : role === "Q01" ? 12 : 15;
    for (const items of batches(assigned,limit)) {
      const id = `${role}:${owner.id}:${items[0].id}`;
      add(qualitySpec(op,id,role,owner.keys,owner.deps ?? deps,{
        knowledgeGroup: role === "Q02" || role === "Q04" ? owner.id : undefined,
        quality:{role,ids:items.map(row => row.id)},
      }));
      for (const item of items) db.prepare("UPDATE study_v5_slot SET state='assigned',authorTask=?,activeTask=? WHERE op=? AND id=? AND state='planned'")
        .run(id,id,op.id,item.id);
    }
  }
}

export function organization(result: Record<string, unknown>, op: Operation): {groups:Group[]; gaps:{section:string;reason:string}[]} {
  const allowed = new Set(sections(op));
  const claims = new Map<string,number>();
  const ids = (value:unknown) => [...new Set(array(value).filter((id): id is string => typeof id === "string" && allowed.has(id)))];
  const groups = array(result.groups).flatMap((value,index) => {
    const group = asRecord(value);
    const primary = ids(group.primary);
    if (typeof group.title !== "string" || !group.title.trim() || typeof group.reason !== "string" || !primary.length) return [];
    for (const id of primary) claims.set(id,(claims.get(id) ?? 0)+1);
    return [{id:`G${index+1}`,title:group.title,primary,related:ids(group.related),reason:group.reason}];
  });
  const declared = new Map(array(result.unresolved).map(value => {
    const row=asRecord(value);
    return [row.section,typeof row.reason === "string" ? row.reason : "unresolved"];
  }));
  const gaps = [...allowed].filter(id => declared.has(id) || claims.get(id) !== 1)
    .map(section => ({section,reason:declared.get(section) ?? (claims.has(section) ? "ambiguous-membership" : "missing-membership")}));
  const held = new Set(gaps.map(gap => gap.section));
  return {groups:groups.map(group => ({...group,primary:group.primary.filter(id => !held.has(id))})).filter(group => group.primary.length),gaps};
}

function readOutput(row: StudyTask | undefined) {
  return row?.state === "done" && row.output ? asRecord(JSON.parse(row.output)) : {};
}

function confirmedContractFailure(db: DatabaseSync, op: Operation, attempt: StudyTask | undefined, errors: string[]) {
  if (!attempt || attempt.state !== "failed" || !attempt.token || !errors.includes(attempt.error ?? "")) return false;
  const saved=db.prepare("SELECT model,error,observation,finished FROM study_v3_attempt WHERE token=? AND op=? AND task=? AND sent IS NOT NULL")
    .get(attempt.token,op.id,attempt.id);
  const observation=saved?.observation ? asRecord(JSON.parse(String(saved.observation))) : {};
  const model=attempt.spec.model;
  return !!model && !!saved?.finished && saved.model===models[model] && saved.error===attempt.error &&
    observation.requestedModel===models[model] && observation.returned===op.pins[model] &&
    observation.status===200 && observation.finish===(attempt.error==="truncated"?"length":"stop");
}

function reviewer(available: Model[], author: Model) {
  return (["nemotron","qwen","glm"] as const).find(model => model !== author && available.includes(model));
}

function markSlot(db: DatabaseSync, op: Operation, slot: Slot, state: State, token: string, decision: unknown, problem: string | null) {
  db.prepare("UPDATE study_v5_slot SET state=?,activeTask=NULL,issue=? WHERE op=? AND id=? AND revision=?")
    .run(state,problem,op.id,slot.id,slot.revision);
  db.prepare("INSERT OR IGNORE INTO study_v5_history VALUES(?,?,?,?,?,?)")
    .run(op.id,slot.id,slot.revision,token,canonical(decision),Date.now());
}

export function saveAuthorDecisions(db: DatabaseSync, op: Operation, task: StudyTask, result: AuthorResult[]) {
  const slots = new Map(slotRows(db,op.id).filter(slot => slot.activeTask === task.id).map(slot => [slot.id,slot]));
  const mechanical=op.source.delivery===mechanicalStudyDelivery;
  let savedCount=0;
  for (const outcome of result) {
    const slot = slots.get(outcome.id);
    if (!slot || !task.token || (task.spec.quality?.revisions?.[slot.id] ?? 0) !== slot.revision) continue;
    db.prepare("UPDATE study_v5_slot SET questionBody=?,rawBody=? WHERE op=? AND id=? AND revision=?")
      .run(outcome.question ? canonical(outcome.question) : null,outcome.raw ? canonical(outcome.raw) : null,op.id,slot.id,slot.revision);
    const repairable=mechanical?["duplicate-id","missing-id","missing-question-fields","missing-option-fields",
      "four-options-required","invalid-option-source","insufficiency-contract"].includes(outcome.problem??""):
      outcome.problem!=="insufficient-source";
    const state=outcome.question?(mechanical?"published":"review"):repairable&&slot.revision===0?"repair":"held";
    markSlot(db,op,slot,state,task.token,outcome,outcome.problem ?? null);
    if(state==="published")savedCount++;
  }
  if(savedCount){
    const published=slotRows(db,op.id).filter(slot=>slot.state==="published").map(slot=>JSON.parse(slot.questionBody!));
    db.prepare("UPDATE study_v3_op SET bank=? WHERE id=? AND finished IS NULL").run(canonical(published),op.id);
    event(db,op.owner,op.id,"study_batch_persisted",task.token!,savedCount);
  }
}

export function saveReviewerDecisions(db: DatabaseSync, op: Operation, task: StudyTask, result: QualityDecision[]) {
  const slots = new Map(slotRows(db,op.id).filter(slot => slot.activeTask === task.id).map(slot => [slot.id,slot]));
  const signatures = new Set(slotRows(db,op.id).filter(slot => slot.state==="approved"&&slot.questionBody)
    .map(slot => exactQuestionSignature(JSON.parse(slot.questionBody!))));
  for (const outcome of result) {
    const slot = slots.get(outcome.id);
    if (!slot || !task.token || task.spec.quality?.revisions?.[slot.id] !== slot.revision) continue;
    const missed = outcome.status === "unverified" && ["review-missing-id","review-duplicate-id","review-contract"].includes(outcome.reason ?? "");
    const alreadyReviewedForRepair = outcome.status === "repair" && !!db.prepare(
      "SELECT 1 FROM study_v5_history WHERE op=? AND id=? AND json_extract(decision,'$.status')='repair' LIMIT 1").get(op.id,slot.id);
    if(outcome.status==="pass"&&slot.questionBody){
      const signature=exactQuestionSignature(JSON.parse(slot.questionBody));
      if(signatures.has(signature)){
        markSlot(db,op,slot,slot.revision===0?"repair":"held",task.token,{reason:"exact-question-duplicate",review:outcome},"exact-question-duplicate");
        continue;
      }
      signatures.add(signature);
    }
    const state = outcome.status === "pass" ? "approved" : outcome.status === "repair" && !alreadyReviewedForRepair ? "repair" :
      missed && slot.reviewTry < 2 ? "review" : "held";
    markSlot(db,op,slot,state,task.token,outcome,outcome.reason ?? null);
  }
}

function revisions(slots: Slot[]) {
  return Object.fromEntries(slots.map(slot => [slot.id,slot.revision]));
}

function grouped<K,T>(values: T[], key: (value:T) => K) {
  const map = new Map<K,T[]>();
  for (const value of values) {
    const id = key(value), group = map.get(id) ?? [];
    group.push(value);
    map.set(id,group);
  }
  return map;
}

export function advanceQuality(db: DatabaseSync, op: Operation, records: StudyTask[], add: Add) {
  if (db.prepare("SELECT 1 FROM study_v4_stop WHERE op=?").get(op.id)) return;
  const rows = new Map(records.map(row => [row.id,row]));
  const sourceKeys = sections(op);
  const mechanical=op.source.delivery===mechanicalStudyDelivery;
  const addOnce: Add = spec => {
    if (rows.has(spec.id)) return;
    add(spec);
    rows.set(spec.id,{id:spec.id,op:op.id,spec,state:"queued",token:null,tries:0,created:Date.now(),lease:0,ready:0,output:null,error:null});
  };

  const initialMap = rows.get("D02-recover") ?? rows.get("D02");
  const reading = readOutput(initialMap);
  const extra = array(reading.needs).filter((id): id is string => typeof id === "string" && sourceKeys.includes(id));
  const contextId = (initialMap?.id ?? "D02")+"-context";
  if (extra.length) addOnce(qualitySpec(op,contextId,"organize",sourceKeys,[initialMap!.id],{primary:extra,model:initialMap!.spec.model}));
  const mapTask = extra.length ? rows.get(contextId) : initialMap;
  const mapEnded = !!mapTask && end(mapTask.state);
  const map = mapEnded ? organization(readOutput(mapTask),op) : null;
  if (map?.groups.length && mapTask) {
    const groupWork = map.groups.map(group => {
      const id = `D03:${group.id}`;
      addOnce(qualitySpec(op,id,"group",group.primary,[mapTask.id],{knowledgeGroup:group.id}));
      const parts = array(readOutput(rows.get(id)).parts).map(asRecord);
      const leaves = parts.map((part,index) => {
        const task = `${id}:part:${index+1}`;
        addOnce(qualitySpec(op,task,"group",group.primary,[],{knowledgeGroup:group.id,anchorIds:part.sources as string[]}));
        return task;
      });
      const final = leaves.length ? `${id}:integrated` : id;
      if (leaves.length) addOnce(qualitySpec(op,final,"group",group.primary,leaves,{knowledgeGroup:group.id}));
      const recorded = rows.get(final);
      const sealed = `${id}:ready`;
      if (recorded && end(recorded.state)) addOnce({ id:sealed,phase:"quality-group",sections:group.primary,
        deps:[final],workflow:"catalog-v5",knowledgeGroup:group.id });
      const size=op.source.sections.filter(section => group.primary.includes(section.key)).reduce((sum,section) => sum+section.anchors.length,0);
      return {id:group.id,keys:group.primary,weight:Math.sqrt(size),deps:[sealed]};
    });
    assignAuthors(db,op,"Q02",groupWork,[],addOnce);
    assignAuthors(db,op,"Q04",groupWork,[],addOnce);
    if (groupWork.every(group => rows.has(group.deps[0]))) {
      const groupTasks = groupWork.flatMap(group => group.deps);
      addOnce(qualitySpec(op,"D04","integrate",sourceKeys,groupTasks));
      const firstLink = rows.get("D04");
      if (confirmedContractFailure(db,op,firstLink,["contract","truncated","links-contract","links-source-contract","invalid-context-request"]) && op.pins.available?.includes("nemotron"))
        addOnce(qualitySpec(op,"D04-recover","integrate",sourceKeys,groupTasks,{model:"nemotron",recovery:true}));
      const link = rows.get("D04-recover") ?? firstLink;
      const needs = array(readOutput(link).needs).filter((id): id is string => typeof id === "string" && sourceKeys.includes(id));
      const finalLink = needs.length ? `${link!.id}-context` : link!.id;
      if (needs.length) addOnce(qualitySpec(op,finalLink,"integrate",sourceKeys,[...groupTasks,link!.id],{primary:needs,model:link!.spec.model}));
      const integrated = rows.get(finalLink);
      if (integrated && end(integrated.state)) {
        const links = array(readOutput(integrated).links);
        if (op.source.profile === nemotronStudyProfile) {
          const parts = groupWork.map(group => {
            const id = "Summary:"+group.id;
            addOnce(qualitySpec(op,id,"summary",group.keys,group.deps,{summaryPart:"group",knowledgeGroup:group.id}));
            return id;
          });
          if (links.length) {
            const id = "Summary:links";
            addOnce(qualitySpec(op,id,"summary",sourceKeys,[finalLink],{summaryPart:"links"}));
            parts.push(id);
          }
          addOnce({id:"Summary",phase:"summary",workflow:"catalog-v5",strictOutput:true,sections:sourceKeys,deps:parts});
        } else {
          addOnce(qualitySpec(op,"Summary","summary",sourceKeys,[...groupTasks,finalLink]));
        }
        if(links.length){
          const basis = op.source.profile === nemotronStudyProfile ?
            groupTasks.filter(id=>rows.get(id)?.state==="done") : groupTasks;
          for (const role of ["Q03","Q05"] as const) assignAuthors(db,op,role,[{id:"book",keys:sourceKeys,weight:1}],[...basis,finalLink],addOnce);
        }else for(const slot of slotRows(db,op.id)){
          if(slot.state==="planned"&&(slot.role==="Q03"||slot.role==="Q05"))
            markSlot(db,op,slot,"held",integrated.token??integrated.id,{},"cross-group-basis-unavailable");
        }
      }
    }
  }

  const slots = slotRows(db,op.id);
  const unavailable = mapEnded && !map?.groups.length;
  if(unavailable && op.source.profile === nemotronStudyProfile && !organizationRecovery(db,op,records))
    addOnce({id:"Summary",phase:"summary",workflow:"catalog-v5",strictOutput:true,sections:sourceKeys,deps:[]});
  for (const slot of slots) {
    if (unavailable && slot.state === "planned") markSlot(db,op,slot,"held","D02",{},"organization-unavailable");
    const task = slot.activeTask && rows.get(slot.activeTask);
    if (task && end(task.state)) {
    const badResponse=confirmedContractFailure(db,op,task,mechanical?["contract","truncated"]:["contract"]);
      const next=badResponse&&slot.state==="assigned"&&slot.revision===0?"repair":
        badResponse&&slot.state==="review"&&slot.reviewTry<2?"review":"held";
      markSlot(db,op,slot,next,task.token ?? task.id,{error:task.error},task.error ?? "result-missing");
    }
  }
  const current = slotRows(db,op.id);
  const repairScope=(slot:Slot)=>{
    if(!mechanical)return slot.authorTask!;
    const issue=slot.issue??"contract";
    const kind=issue.includes("source")?"addresses":issue.includes("fields")||issue==="four-options-required"?"fields":"envelope";
    return slot.authorTask+"\0"+kind;
  };
  for (const [,group] of grouped(current.filter(slot=>slot.state==="repair"),repairScope)) {
    const name=group[0].authorTask!;
    const original = rows.get(name);
    if (!original) continue;
    const issues = Object.fromEntries(group.map(slot => {
      const last=db.prepare("SELECT decision FROM study_v5_history WHERE op=? AND id=? ORDER BY at DESC,rowid DESC LIMIT 1").get(op.id,slot.id);
      const decision=last ? asRecord(JSON.parse(String(last.decision))) : {};
      return [slot.id,{reason:slot.issue!,prior:slot.questionBody ? JSON.parse(slot.questionBody) : slot.rawBody ? JSON.parse(slot.rawBody) : null,
        sources:array(decision.sources).filter((id): id is string => typeof id === "string")}];
    }));
    const id = `${name}:repair:${group[0].id}:${group[0].revision+1}`;
    group.forEach(slot => db.prepare("UPDATE study_v5_slot SET revision=revision+1,state='assigned',activeTask=?,reviewTry=0 WHERE op=? AND id=?")
      .run(id,op.id,slot.id));
    addOnce({...original.spec,id,quality:{kind:"repair",role:group[0].role,ids:group.map(slot => slot.id),issues,
      revisions:Object.fromEntries(group.map(slot => [slot.id,slot.revision+1]))}});
  }

  const after = slotRows(db,op.id);
  if(mechanical){
    if(!mapEnded||op.finished!==null||after.some(slot=>slot.state!=="held"&&slot.state!=="published"))return;
    if(op.kind==="summary"&&[...rows.values()].some(row=>!end(row.state)))return;
    const held=after.filter(slot=>slot.state==="held").map(slot=>({id:slot.id,role:slot.role,reason:slot.issue,revision:slot.revision}));
    const count=after.length-held.length;
    db.prepare("UPDATE study_v3_op SET bank=coalesce(bank,'[]'),held=?,finished=? WHERE id=? AND finished IS NULL")
      .run(canonical(held),Date.now(),op.id);
    event(db,op.owner,op.id,"study_bank_saved",op.id,count);
    return;
  }
  const authorsPending = after.some(slot => ["planned","assigned","repair"].includes(slot.state));
  if (authorsPending && op.source.profile !== nemotronStudyProfile) return;
  const ordered = new Map<string,Slot>();
  const byAcceptance=[...after.filter(slot=>slot.state==="approved"),...after.filter(slot=>slot.state==="review")];
  for (const slot of byAcceptance) {
    if (!slot.questionBody || !["review","approved"].includes(slot.state)) continue;
    const signature = exactQuestionSignature(JSON.parse(slot.questionBody));
    if (!ordered.has(signature)) ordered.set(signature,slot);
    else if (slot.state === "review" && !slot.activeTask) {
      markSlot(db,op,slot,slot.revision === 0 ? "repair" : "held","deduplicate@"+slot.revision,{reason:"exact-question-duplicate"},"exact-question-duplicate");
    }
  }
  const eligible = slotRows(db,op.id);
  if (op.source.profile !== nemotronStudyProfile && eligible.some(slot => slot.state === "repair")) return;
  const groupBySection=new Map((map?.groups??[]).flatMap(group=>group.primary.map(section=>[section,group.id] as const)));
  const groupBySource=new Map(op.source.sections.flatMap(section=>section.anchors.map(anchor=>[anchor.id,groupBySection.get(section.key)] as const)));
  for (const [,pending] of grouped(eligible.filter(slot => slot.state === "review" && !slot.activeTask && !!slot.questionBody),
     slot => `${(JSON.parse(slot.questionBody!) as Question).author}:${slot.reviewTry}`)) {
    const author = (JSON.parse(pending[0].questionBody!) as Question).author;
    const model = op.source.profile === nemotronStudyProfile ? "nemotron" : reviewer(op.pins.available ?? [],author);
    if (!model) {
      pending.forEach(slot => markSlot(db,op,slot,"held","no-reviewer",{},"independent-reviewer-unavailable"));
      continue;
    }
    for (const batch of batches(pending,15)) {
      if (authorsPending && batch.length < 15) continue;
      const items = batch.map(slot => JSON.parse(slot.questionBody!) as Question);
      const revisionMap = revisions(batch);
      const id = `review:${batch[0].id}:${batch[0].revision}:${batch[0].reviewTry}`;
      const sourceGroups=Object.fromEntries(items.map(question=>[question.id,[...new Set(question.evidence.flatMap(source=>{
        const group=groupBySource.get(source);
        return group ? [group] : [];
      }))]]));
      const round=op.source.profile===nemotronStudyProfile ? batch[0].reviewTry : undefined;
      addOnce(qualitySpec(op,id,"review",sourceKeys,[],{model,items,quality:{kind:"review",round,
        revisions:revisionMap,ids:items.map(q => q.id),sourceGroups}}));
      batch.forEach(slot => db.prepare("UPDATE study_v5_slot SET activeTask=?,reviewTry=reviewTry+1 WHERE op=? AND id=?")
        .run(id,op.id,slot.id));
    }
  }
  const finalSlots = slotRows(db,op.id);
  if (!mapEnded || !finalSlots.every(slot => slot.state === "held" || slot.state === "approved")) return;
  if (op.kind === "summary" && [...rows.values()].some(row => !end(row.state))) return;
  if (op.finished !== null) return;
  const bank:Question[]=[], signatures=new Set<string>();
  for(const slot of finalSlots.filter(slot=>slot.state==="approved")){
    const question=JSON.parse(slot.questionBody!) as Question;
    const signature=exactQuestionSignature(question);
    if(signatures.has(signature))markSlot(db,op,slot,"held","bank-signature@"+slot.revision,{},"exact-question-duplicate");
    else {signatures.add(signature);bank.push(question);}
  }
  const held = slotRows(db,op.id).filter(slot => slot.state === "held").map(slot => ({id:slot.id,role:slot.role,reason:slot.issue,revision:slot.revision}));
  db.prepare("UPDATE study_v3_op SET bank=?,held=?,finished=? WHERE id=? AND finished IS NULL")
    .run(canonical(bank),canonical(held),Date.now(),op.id);
  event(db,op.owner,op.id,"study_bank_saved",op.id,bank.length);
}

export function qualityProgress(db: DatabaseSync, id: string) {
  const row = db.prepare("SELECT allocation FROM study_v5_plan WHERE op=?").get(id);
  if (!row) return undefined;
  const allocation = JSON.parse(String(row.allocation)) as QuestionAllocation;
  const slots = slotRows(db,id);
  const count = (state: State) => slots.filter(slot => slot.state === state).length;
  return {allocation,approved:count("approved"),published:count("published"),held:count("held"),repair:count("repair"),review:count("review"),
    pending:count("planned")+count("assigned"),
    roles:qualityRoles.map(role => ({role,target:allocation.counts[role],
      approved:slots.filter(slot=>slot.role===role&&slot.state==="approved").length,
      published:slots.filter(slot=>slot.role===role&&slot.state==="published").length})),
  };
}

export function organizationRecovery(db: DatabaseSync, op: Operation, records: StudyTask[]) {
  const attempt = records.find(row => row.id === "D02");
  if (op.source.workflow !== "catalog-v5" || !confirmedContractFailure(db,op,attempt,["contract","truncated","organization-contract","invalid-context-request"]) ||
      records.some(row => row.id === "D02-recover") ||
      !op.pins.available?.includes("nemotron") || db.prepare("SELECT 1 FROM study_v4_stop WHERE op=?").get(op.id)) return null;
  return qualitySpec(op,"D02-recover","organize",sections(op),[],{model:"nemotron",recovery:true});
}

export function reopenOrganization(db: DatabaseSync, op: Operation, recovery: Spec, add: Add) {
  add(recovery);
  db.prepare("UPDATE study_v5_slot SET state='planned',issue=NULL WHERE op=? AND state='held' AND issue='organization-unavailable' AND revision=0 AND authorTask IS NULL")
    .run(op.id);
  // The first live build sent full digests. Reopen only exact address failures with the new wire representation.
  const addressRecovery=op.source.profile===nemotronStudyProfile ? 0 : db.prepare(`UPDATE study_v5_slot AS s SET state='repair' WHERE op=? AND role='Q01' AND state='held'
    AND issue='invalid-option-source' AND revision<=1 AND EXISTS (SELECT 1 FROM study_v5_history h
    WHERE h.op=s.op AND h.id=s.id AND h.revision=s.revision AND json_extract(h.decision,'$.problem')='invalid-option-source')`)
    .run(op.id).changes;
  db.prepare("UPDATE study_v3_op SET finished=NULL WHERE id=?").run(op.id);
  event(db,op.owner,op.id,"study_selective_organization_recovery",recovery.id,Number(addressRecovery),null,"reader");
}

export function summaryRecovery(db: DatabaseSync, op: Operation, records: StudyTask[]): Spec | null {
  const first=records.find(task=>task.id==="Summary");
  if(op.source.workflow!=="catalog-v5"||!first||!op.pins.available?.includes("nemotron")||first.spec.model==="nemotron"||
     records.some(task=>task.id==="Summary-recover")||db.prepare("SELECT 1 FROM study_v4_stop WHERE op=?").get(op.id)||
     !confirmedContractFailure(db,op,first,["contract","truncated","summary-without-source"]))return null;
  return {...first.spec,id:"Summary-recover",model:"nemotron",recovery:true};
}

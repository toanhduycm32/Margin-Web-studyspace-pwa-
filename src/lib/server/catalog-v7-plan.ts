import {apportion,questionAllocation,questionIds,qualityRoles} from "./catalog-study-quality";
import type {Role} from "./autonomous-study-provider";
import {digest,validateCatalog,type Catalog} from "./catalog-v7-source";
import type {nemotronRequestModel} from "./nemotron-study-profile";

export type Lane=Role|"D03"|"D04"|"Summary";
type Release={quizEdition?:"standalone-2"|"standalone-3"|"standalone-4";authoring:"og1";kind:"quiz"|"summary"};
export type Task=Partial<Release>&{id:string;lane:Lane;scope:string;ids:string[];deps:string[];size:number;revision:number;
  evidenceContract?:2|3|4|5;compactBook?:true;range?:{parent:string;start:number;end:number}};
export type Plan=Partial<Release>&{version:"source-first-v1";source:string;target:number;clinical:boolean;independent:number;
  counts:Record<Role,number>;tasks:Task[];warnings:string[];responseModel?:typeof nemotronRequestModel};
export function body(c:Catalog,scope:string){
  const r=c.regions.find(n=>n.id===scope);
  if(!r)throw Error("unknown-scope");
  return c.blocks.slice(r.start,r.end).filter(b=>b.kind==="body"&&b.text.trim());
}
// Only D03 admits lossless independent section reads. Keep the lesson identity
// for every fact and include the introduction in the first complete range.
// Authors that require a whole lesson must never silently receive a fragment.
export function sectionParts(c:Catalog,t:Task):Task[]{
  if(t.lane!=="D03"||t.range||t.ids.length||t.revision)return [];
  const group=c.regions.find(r=>r.id===t.scope&&r.level===0);
  if(!group)return [];
  const sections=c.regions.filter(r=>r.parent===t.scope);
  if(sections.length<2||sections.some(r=>r.match==="uncertain"))return [];
  const addresses=body(c,t.scope);
  const ranges=sections.map((r,i)=>({parent:t.id,start:i?r.start:group.start,end:sections[i+1]?.start??group.end}));
  const partition=ranges.map(r=>c.blocks.slice(r.start,r.end).filter(b=>b.kind==="body"&&b.text.trim()));
  if(partition.some(slice=>!slice.length)||digest(partition.flat().map(b=>b.id))!==digest(addresses.map(b=>b.id)))return [];
  return ranges.map((range,i)=>({...t,id:t.id+"-section-"+(i+1),range,
    size:partition[i].reduce((n,b)=>n+b.text.length,0)}));
}
function mass(c:Catalog,scope:string){
  const seen=new Set<string>();
  let line="";
  const flush=()=>{
    const text=line.normalize("NFC").toLowerCase().replace(/\s+/gu," ").trim();
    if(text.length>=16&&/\p{L}/u.test(text))seen.add(text);
    line="";
  };
  let owner="";
  for(const b of body(c,scope)){
    if(b.owner!==owner||/^\s*[-•]/.test(b.text))flush();
    owner=b.owner;line+=" "+b.text;
    if(b.table||/[.!?;:]$/u.test(line.trim()))flush();
  }
  flush();
  return seen;
}
// Legacy reconstruction must preserve the absence and order of every field.
export function releasePlan(c:Catalog,kind:Release["kind"],limit?:number){
  if(kind!=="quiz"&&kind!=="summary")throw Error("unknown-product");
  return authorPlan(c,kind,limit,kind==="quiz"?"standalone-4":undefined);
}
// A saved nonce must replay its original prompt bytes, including pre-edition jobs.
export function authorPlan(c:Catalog,kind:Release["kind"],limit?:number,edition?:Release["quizEdition"]){
  const plan=planCatalog(c,kind==="quiz",limit,5,true,"og1");
  if(edition){
    if(kind!=="quiz")throw Error("wire-version");
    plan.quizEdition=edition;
    for(const task of plan.tasks)if(task.ids.length||edition==="standalone-4")task.quizEdition=edition;
  }
  return plan;
}
export function planCatalog(c:Catalog,quiz:boolean,limit?:number,evidenceContract?:Task["evidenceContract"],compactBook=true,authoring?:Release["authoring"]):Plan{
  const release:Release|undefined=authoring?{authoring,kind:quiz?"quiz":"summary"}:undefined;
  validateCatalog(c);
  const lessons=c.regions.filter(n=>!n.level);
  const sections=lessons.flatMap(r=>{
    const direct=c.regions.filter(n=>n.parent===r.id);
    return direct.length?direct:[r];
  });
  const evidence=lessons.flatMap(r=>body(c,r.id));
  const independent=new Set(lessons.flatMap(r=>[...mass(c,r.id)])).size;
  if(!independent)throw Error("no-independent-passages");
  const scale=questionAllocation({clinicalCandidate:c.clinical,pages:c.pages.length,groups:[],excluded:[],
    sections:[{key:"root",group:"",title:"",anchors:evidence}]},"quiz").target;
  const cap=c.clinical?scale:Math.min(scale,independent);
  if(limit!==undefined&&(!Number.isSafeInteger(limit)||limit<1||limit>cap||c.clinical&&limit!==scale))throw Error("target-limit");
  const target=quiz?limit??cap:0;
  const mix=apportion(target,c.clinical?[30,15,10,25,20]:[45,30,25,0,0]);
  const counts=Object.fromEntries(qualityRoles.map((role,i)=>[role,mix[i]])) as Record<Role,number>;
  const tasks:Task[]=[],warnings:string[]=[];
  const add=(id:string,lane:Lane,scope:string,deps:string[]=[],ids:string[]=[])=>{
    tasks.push({...release,id,lane,scope,deps,ids,revision:0,size:scope?body(c,scope).reduce((n,b)=>n+b.text.length,0):0,
      ...(evidenceContract===5 || quiz&&evidenceContract===4&&(lane==="D03"||lane==="D04"||ids.length)?{evidenceContract}:
        quiz&&evidenceContract&&(lane==="D04"||ids.length)?{evidenceContract:lane==="D04"?2:evidenceContract}:{}),
      ...(evidenceContract===5&&compactBook&&id==="Summary-book"?{compactBook:true as const}:{})});
  };
  const groups=lessons.map((g,i)=>{
    const id="D03-"+(i+1);
    add(id,"D03",g.id);
    if(!release||!quiz)add("Summary-"+(i+1),"Summary",g.id,[id]);
    return id;
  });
  add("D04","D04","",groups);
  if(!release||!quiz)add("Summary-book","Summary","",["D04"]);
  for(const role of qualityRoles){
    if(!counts[role])continue;
    const ids=questionIds(role,counts[role]);
    const cross=role==="Q03"||role==="Q05";
    const units=cross?[""]:(role==="Q01"?sections:lessons).map(g=>g.id);
    const weights=units.map(id=>id?Math.sqrt(mass(c,id).size):1);
    const base=role==="Q01"?weights.filter(Boolean).length:0;
    if(base>ids.length)warnings.push("Q01: "+base+" mục có nguồn nhưng chỉ có "+ids.length+" vị trí.");
    const reserve=base<=ids.length&&role==="Q01";
    const extra=apportion(ids.length-(reserve?base:0),weights);
    const batch=cross?8:role==="Q01"?12:15;
    let cursor=0;
    units.forEach((scope,i)=>{
      if(!weights[i])return;
      const n=extra[i]+Number(reserve);
      for(let j=0;j<n;j+=batch){
        const pack=ids.slice(cursor+j,cursor+Math.min(n,j+batch));
        add("write-"+pack[0],role,scope,cross?["D04"]:[],pack);
      }
      cursor+=n;
    });
    if(cursor!==ids.length)throw Error("allocation-gap");
  }
  for(const r of c.regions)if(r.match==="uncertain")warnings.push("Kiểm tra ranh giới "+r.title);
  for(const b of c.blocks)if(b.kind==="boundary-uncertain")
    warnings.push("Trang "+b.page+", dòng "+(b.line+1)+" · "+b.text.trim());
  const seen=new Set<string>();
  for(const task of tasks){
    if(seen.has(task.id)||task.deps.some(d=>!seen.has(d)&&!tasks.some(t=>t.id===d&&t.lane==="D03")))throw Error("dependency");
    seen.add(task.id);
  }
  const assigned=tasks.flatMap(t=>t.ids);
  if(assigned.length!==target||new Set(assigned).size!==target)throw Error("slot-inventory");
  return {...release,version:"source-first-v1",source:digest(c),target,independent,clinical:c.clinical,counts,tasks,warnings};
}

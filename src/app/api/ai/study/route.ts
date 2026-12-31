import { createHash } from "node:crypto";
import { AppError } from "@/lib/server/errors";
import { readBodyBytes, readJsonBody } from "@/lib/server/body";
import { driveFetch } from "@/lib/server/google";
import { withSession } from "@/lib/server/session";
import { checkedPdf, getDocumentRecord } from "@/lib/server/store";
import { event, subject } from "@/lib/server/section-quiz-runtime-store";
import { orderedOptions, type Lesson } from "@/lib/server/autonomous-study-design";
import { getStudy, operation, stopStudy, studyEnabled, studyTransaction, tasks } from "@/lib/server/autonomous-study-store";
import { organization, qualityProgress } from "@/lib/server/catalog-study-lifecycle";

import { scoreStudy } from "@/lib/server/autonomous-study-worker";
import { matchingStudyHolds, matchingSummaryHolds, readStudyReview, studyReviewHolds } from "@/lib/server/autonomous-study-review";
import { validIntent } from "@/lib/shared/quiz-attempt";
import { mechanicalStudyDelivery } from "@/lib/server/nemotron-study-profile";

import {digest,extractCatalog,type Catalog,type Edit} from "@/lib/server/catalog-v7-source";
import {releasePlan} from "@/lib/server/catalog-v7-plan";
import {verify7,begin7,readLegacy,ready7,transaction7,v7Local,v7Protocol,v7Requested,select7} from "@/lib/server/catalog-v7-store";
import {mutateStudy7} from "@/lib/server/catalog-cloud-commands";
import {cards7,view7} from "@/lib/server/catalog-v7-lifecycle";

export const runtime="nodejs";
export const maxDuration=300;
export const preferredRegion="iad1";
const unavailable=()=>new AppError(404,"Không tìm thấy lượt học cho phiên này.");

// Per-process, bounded, completed previews only. Keep neither PDF bytes nor session tokens.
type PreviewEntry={catalog:Catalog;expires:number;bytes:number;plan:string;timer:ReturnType<typeof setTimeout>};
const previews=new Map<string,PreviewEntry>();
const budget=24*1024*1024,ttl=120_000;
function discard(key:string){
  const old=previews.get(key);
  if(old){clearTimeout(old.timer);previews.delete(key)}
}
function remember(key:string,catalog:Catalog,plan:string){
  const bytes=Buffer.byteLength(JSON.stringify(catalog));
  if(bytes>budget)return;
  discard(key);
  let total=bytes;
  for(const entry of previews.values())total+=entry.bytes;
  for(const [id,entry] of previews){
    if(total<=budget&&previews.size<4)break;
    total-=entry.bytes;discard(id);
  }
  const timer=setTimeout(()=>discard(key),ttl);
  timer.unref?.();
  previews.set(key,{catalog,plan,bytes,expires:Date.now()+ttl,timer});
}

async function study(request:Request) {
  const hosted=!!process.env.VERCEL&&process.env.MARGIN_HOSTED_CATALOG==="1";
  if (!hosted&&!studyEnabled()) return new Response(null,{status:404});
  return withSession(request,async session=>{
    const url=new URL(request.url);
    const doc=url.searchParams.get("id") ?? "";
    const kind=url.searchParams.get("kind")??"quiz";
    if(kind!=="quiz"&&kind!=="summary")throw unavailable();
    if (!request.headers.get("X-Margin-Session")||!/^[\w-]{8,160}$/.test(doc)) throw unavailable();
    const owner=subject(session.sub);
    const receipt=url.searchParams.get("receipt");
    let selectedOp=url.searchParams.get("op");
    if(selectedOp?.startsWith("receipt:"))throw unavailable();
    if(receipt!==null){
      if(request.method!=="GET"||!session.connectedAt||!validIntent(receipt)||selectedOp!==null||
        url.searchParams.has("legacy")||url.searchParams.get("protocol")!==v7Protocol||
        ["receipt","kind","id","protocol"].some(key=>url.searchParams.getAll(key).length!==1))throw unavailable();
      selectedOp="receipt:"+receipt+":"+digest(session.connectedAt);
    }
    const [source]=await Promise.all([checkedPdf(session.accessToken,doc),getDocumentRecord(session.accessToken,doc,session.sub)]);
    const md5=source.md5Checksum!;
    // Both paths check Drive permissions and the library record on every request,
    // including a cache hit. A cold request owns its own transport and abort signal.
    async function prepare(b:{action:string;edits?:Edit[];limit?:number;preview?:string},product:"quiz"|"summary"){
      const revision=source.version!,connectedAt=session.connectedAt;
      const size=Number(source.size),ceiling=80*1024*1024;
      if(!revision||!md5||!Number.isSafeInteger(size)||size<=0)throw unavailable();
      if(size>ceiling)throw new AppError(413,"Tạo học liệu hỗ trợ PDF tối đa 80 MiB. Bạn vẫn có thể đọc PDF.");
      if(b.edits!==undefined&&(!Array.isArray(b.edits)||b.edits.length>128||
         b.edits.some(x=>!x||!Number.isSafeInteger(x.page)||!Number.isSafeInteger(x.line)||
         !["section","body","exclude"].includes(x.use))))throw unavailable();
      if(b.limit!==undefined&&(!Number.isSafeInteger(b.limit)||b.limit<1||product!=="quiz"))throw unavailable();
      const edits=b.edits??[],preview=b.action==="preview";
      if(!preview&&b.preview===undefined&&(edits.length||b.limit!==undefined))
        throw new AppError(409,"Xem lại phân mục trước khi tạo.");
      const key=digest(["layout-v7/1",v7Protocol,hosted,owner,doc,revision,md5,size,connectedAt,product,edits,
        process.env.MARGIN_STUDY_CLINICAL_SHA256,process.env.MARGIN_STUDY_ACCEPT_SHA256,process.env.MARGIN_STUDY_ACCEPT_MD5]);
      const cached=previews.get(key);
      request.signal.throwIfAborted();
      let c=cached&&cached.expires>Date.now()&&(preview||cached.plan===b.preview)?cached.catalog:undefined;
      if(!c){
        const media=await driveFetch(session.accessToken,"https://www.googleapis.com/drive/v3/files/"+encodeURIComponent(doc)+"?alt=media",
          {signal:request.signal});
        if(media.status!==200)throw new AppError(502,"Chưa đọc đủ PDF.");
        const bytes=await readBodyBytes(media,ceiling);
        const observed=await checkedPdf(session.accessToken,doc);
        const fingerprint=createHash("sha256").update(bytes).digest("hex");
        if(bytes.byteLength!==size||createHash("md5").update(bytes).digest("hex")!==md5||
          observed.version!==revision||observed.md5Checksum!==md5||Number(observed.size)!==size||
          !hosted&&(process.env.MARGIN_STUDY_ACCEPT_MD5&&process.env.MARGIN_STUDY_ACCEPT_MD5!==md5||
            process.env.MARGIN_STUDY_ACCEPT_SHA256&&process.env.MARGIN_STUDY_ACCEPT_SHA256!==fingerprint))
          throw new AppError(412,"Nguồn PDF đã thay đổi.");
        c=await extractCatalog(bytes,{owner,doc,md5,revision,fingerprint,connectedAt},edits,fingerprint===process.env.MARGIN_STUDY_CLINICAL_SHA256)
          .catch(error=>{if(!hosted)throw error;throw new AppError(502,"Không đọc được cấu trúc PDF trên máy chủ.")});
      }
      request.signal.throwIfAborted();
      const plan=releasePlan(c,product,b.limit),hash=digest(plan);
      if(!preview){
        // A historical preview identified the source. Only begin7 can verify
        // that its immutable payload already exists. New work still needs hash.
        if(b.preview!==undefined&&b.preview!==hash&&b.preview!==plan.source)
          throw new AppError(409,"Xem lại phân mục trước khi tạo.");
        return {catalog:c};
      }
      const catalog=c;
      const response=Response.json({preview:hash,source:plan.source,kind:product,authoring:plan.authoring,target:plan.target,clinical:c.clinical,
        independent:plan.independent,warnings:plan.warnings,advisory:true,counts:plan.counts,
        regions:c.regions.map(r=>({title:r.title,level:r.level,match:r.match,page:catalog.blocks[r.start].page,line:catalog.blocks[r.start].line})),
        missing:c.blocks.filter(x=>["missing-text","table-unresolved","uncertain","boundary-uncertain","figure"].includes(x.kind)).map(x=>({page:x.page,line:x.line,kind:x.kind}))},
        {headers:{"Cache-Control":"private, no-store"}});
      if(owner&&connectedAt)remember(key,c,hash);
      return {response};
    }
    if(hosted){
      if(!source.version||url.searchParams.get("protocol")!==v7Protocol||url.searchParams.has("legacy"))throw unavailable();
      const {callWorker}=await import("@/lib/server/hosted-sandbox.mjs");
      const revision=source.version,connectedAt=session.connectedAt;
      const b=request.method==="GET"?{action:"read",op:selectedOp??undefined}:
        await readJsonBody<{action:string;op?:string;nonce?:string;edits?:Edit[];limit?:number;preview?:string;
          question?:string;attempt?:string;choices?:unknown;bank?:string}>(request,16384);
      if(!["read","begin","preview","answer","stop","continue","extend"].includes(b.action))throw unavailable();
      if(request.method!=="GET"&&b.op!==undefined&&(typeof b.op!=="string"||b.op.startsWith("receipt:")))throw unavailable();
      const started=Date.now();
      let catalog;
      if("edits" in b||b.action==="begin"||b.action==="preview"){
        if(b.action!=="begin"&&b.action!=="preview")throw unavailable();
        const p=b as {nonce?:string;edits?:Edit[];limit?:number;preview?:string};
        if(b.action==="begin"&&(!p.nonce||!validIntent(p.nonce)))throw unavailable();
        const result=await prepare(b,kind);
        if(result.response)return result.response;
        catalog=result.catalog;
      }
      const reply=await callWorker({owner,connectedAt,doc,revision,md5,kind,started,catalog,
        journal:url.searchParams.get("journal")==="1",command:b});
      if(reply.status)throw new AppError(reply.status,reply.error);
      return Response.json(reply.data,{headers:{"Cache-Control":"private, no-store"}});
    }
    if(v7Requested()){
      if(!v7Local()||!source.version||url.searchParams.get("protocol")!==v7Protocol)throw unavailable();
      const revision=source.version,connectedAt=session.connectedAt;
      transaction7(db=>verify7(db,owner,connectedAt));
      const legacyId=url.searchParams.get("legacy");
      const legacy=readLegacy(db=>{
        if(!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='study_v3_op'").get())return [];
        return db.prepare("SELECT id,kind,created FROM study_v3_op WHERE owner=? AND doc=? AND md5=? ORDER BY created DESC")
          .all(owner,doc,md5);
      })??[];
      if(legacyId){
        if(request.method!=="GET"||!legacy.some(x=>x.id===legacyId))throw unavailable();
        return readLegacy(db=>{
          const saved=operation(db,legacyId);
          if(saved.owner!==owner||saved.doc!==doc||saved.md5!==md5)throw unavailable();
          const denied=new Set(studyReviewHolds(saved).map(h=>h.id));
          const summary=tasks(db,legacyId).findLast(t=>t.state==="done"&&t.spec.phase==="summary"&&!t.spec.summaryPart);
          const parts=(summary?.output?JSON.parse(summary.output):[]) as Lesson[];
          const review=readStudyReview(saved),blocked=new Set(matchingSummaryHolds(legacyId,parts,review).map(x=>x.digest));
          return Response.json({id:legacyId,state:"archive",legacy,readOnly:true,questions:cards7((saved.bank??[]).filter(q=>!denied.has(q.id))),
            summary:parts.filter(s=>!blocked.has(createHash("sha256").update(JSON.stringify(s)).digest("hex"))).map(s=>({text:s.text,pages:[]})),
            history:db.prepare("SELECT question,score,at FROM study_v3_practice WHERE op=? ORDER BY at DESC").all(legacyId)});
        })!;
      }
      const current7=(id?:string)=>transaction7(db=>{
        const selected=id??selectedOp;
        verify7(db,owner,connectedAt);
        const {op,versions}=select7(db,owner,doc,md5,revision,kind,selected);
        if(!op)return Response.json({state:"new",kind,protocol:v7Protocol,legacy,versions});
        return Response.json({...view7(db,op,url.searchParams.get("journal")==="1"),legacy,versions});
      });
      if(request.method==="GET")return current7();
      const b=await readJsonBody<{action:string;op?:string;nonce?:string;edits?:Edit[];limit?:number;preview?:string;
        question?:string;attempt?:string;choices?:unknown;bank?:string}>(request,16384);
      if(b.action==="begin"||b.action==="preview"){
        const requested=Date.now();
        if(b.action==="begin"&&(!b.nonce||!validIntent(b.nonce)||!ready7()))throw new AppError(409,"Kiểm tra worker Catalog v7 trước khi tạo.");
        const result=await prepare(b,kind);
        if(result.response)return result.response;
        return current7(begin7(result.catalog,kind,b.nonce!,requested,b.limit,b.preview));
      }
      const reply=transaction7(db=>mutateStudy7(db,{owner,connectedAt,doc,md5,revision,kind},b));
      return reply?Response.json(reply):current7(b.op);
    }
    if(url.searchParams.has("protocol"))throw unavailable();
    const current=()=>studyTransaction(db=>{
      const exact=getStudy(db,owner,doc,md5,kind);
      if(exact)return exact;
      const related=getStudy(db,owner,doc,md5,kind==="summary"?"quiz":"summary");
      return kind==="summary"||related?.source.workflow==="catalog-v5"?related:undefined;
    });
    let op=current();
    if (request.method==="POST") {
      const body=await readJsonBody<{action?:string; question?:string; attempt?:string; choices?:unknown; op?:string}>(request,4096);
      // Older banks remain readable, but these writers cannot bind the new author contract.
      if(["begin","continue","summarize-saved"].includes(body.action??""))
        throw new AppError(409,"Chỉ tạo học liệu mới bằng Catalog v7. Dữ liệu đã lưu vẫn mở được.");
      if (body.action==="stop"&&op&&body.op===op.id) {
        const id=op.id;
        studyTransaction(db=>stopStudy(db,owner,id));
        op=current();

      } else if (body.action==="answer") {
        const selected=op?.bank?.find(x=>x.id===body.question);
        const attempt=body.attempt;
        if (!op || !selected || op.id!==body.op || !attempt || !validIntent(attempt)) throw unavailable();
        if(op.source.delivery!==mechanicalStudyDelivery&&studyReviewHolds(op).some(item=>item.id===selected.id))
          throw new AppError(409,"Câu này được giữ lại để đối chiếu nguồn.");
        const score=scoreStudy(selected,body.choices);
        if (score===null) throw new AppError(400,"Kiểm tra số và mã lựa chọn.");
        const id=op.id, serialized=JSON.stringify([...(body.choices as string[])].sort());
        studyTransaction(db=>{
          db.prepare("INSERT OR IGNORE INTO study_v3_practice VALUES(?,?,?,?,?,?)")
            .run(id,attempt,selected.id,serialized,score,Date.now());
          const saved=db.prepare("SELECT question,choices FROM study_v3_practice WHERE op=? AND attempt=?").get(id,attempt);
          if (saved?.question!==selected.id || saved?.choices!==serialized) throw new AppError(409,"Lượt đã được dùng.");
          event(db,owner,id,"study_answer",attempt,score,null,"reader");
        });
        const refs=new Set(selected.evidence);
        return Response.json({score,explanation:selected.explanation,
          key:selected.options.filter(o=>o.correct).map(o=>o.id),
          reviews:selected.options.map(o=>({id:o.id,rationale:o.rationale,sources:o.sources})),
          sources:op.source.sections.flatMap(s=>s.anchors.filter(a=>refs.has(a.id))),
        });
      } else throw new AppError(400,"Yêu cầu học liệu không hợp lệ.");
    }
    if (!op) return Response.json({state:"new"});
    const id=op.id;
    return studyTransaction(db=>{
      const selected=operation(db,id);
      const mechanical=selected.source.delivery===mechanicalStudyDelivery;
      const records=tasks(db,selected.id);
      const quality=selected.source.workflow==="catalog-v5"?qualityProgress(db,id):undefined;
      const review=mechanical?null:readStudyReview(selected);
      const reviewHolds=mechanical?[]:matchingStudyHolds(selected,review);
      const reviewSet=new Set(reviewHolds.map(item=>item.id));
      const visibleBank=selected.bank?.filter(question=>!reviewSet.has(question.id));
      const summary=records.findLast(t=>t.spec.phase==="summary"&&!t.spec.summaryPart&&t.state==="done");
      const summaryProgress=records.findLast(t=>t.spec.phase==="summary"&&!t.spec.summaryPart);
      const lesson=(summary?.state==="done"?JSON.parse(summary.output!):[]) as Lesson[];
      const summaryHolds=mechanical?[]:matchingSummaryHolds(selected.id,lesson,review);
      const reviewSummary=new Set(summaryHolds.map(item=>item.digest));
      const visibleSummary=lesson.filter(item=>!reviewSummary.has(createHash("sha256").update(JSON.stringify(item)).digest("hex")));
      for(const item of reviewHolds)event(db,owner,selected.id,"study_review_hold",item.id+"-"+item.digest,null,null,"reader");
      for(const item of summaryHolds)event(db,owner,selected.id,"study_summary_review_hold",item.digest,null,null,"reader");
      const stopped=!!db.prepare("SELECT 1 FROM study_v4_stop WHERE op=?").get(id);
      if (url.searchParams.get("journal")==="1") {
        const timeline=db.prepare("SELECT sequence,event,at,actor,kind,count,latency FROM events WHERE owner=? AND run=? ORDER BY sequence")
          .all(owner,selected.id);
        const attempts=db.prepare(`SELECT a.task,a.token,a.model,a.queued,r.at AS firstReady,a.claimed,a.sent,a.finished,
          a.observation,a.error,p.configured,p.effective,p.rpm,p.inFlight,p.rolling FROM study_v3_attempt a
          LEFT JOIN study_v6_ready r ON r.op=a.op AND r.task=a.task LEFT JOIN study_v6_admission p ON p.token=a.token
          WHERE a.op=? ORDER BY a.rowid`)
          .all(selected.id).map(a=>({...a,observation:typeof a.observation==="string"?JSON.parse(a.observation):null}));
        const slots=quality?db.prepare("SELECT id,role,state,revision,authorTask,activeTask,issue,reviewTry FROM study_v5_slot WHERE op=? ORDER BY id").all(id):undefined;
        const decisionHistory=quality?db.prepare("SELECT id,revision,token,at,json_extract(decision,'$.status') AS review,json_extract(decision,'$.problem') AS problem FROM study_v5_history WHERE op=? ORDER BY rowid").all(id):undefined;
        return Response.json({id:selected.id,started:selected.created,finished:selected.finished,modelPins:selected.pins,quality,slots,decisionHistory,
          source:{workflow:selected.source.workflow,delivery:selected.source.delivery,fingerprint:selected.source.fingerprint,pages:selected.source.pages,groups:selected.source.groups.length,
            sections:selected.source.sections.length,excluded:selected.source.excluded,
            catalog:selected.source.workflow?selected.source.sections.map(({key,identity,title,startPage,endPage,missing,anchors})=>
              ({key,identity,title,startPage,endPage,missing,anchors:anchors.length,unresolvedTables:anchors.filter(a=>a.uncertain).length})):undefined},
          stages:records.map(t=>{
            const saved=t.output&&["catalog-seal","links-seal","group","group-join","quality-group","organize"].includes(t.spec.phase)?JSON.parse(t.output):undefined;
            return {id:t.id,phase:t.spec.phase,after:t.spec.deps,model:t.spec.model,batch:t.spec.items?.length,
              assignment:t.spec.quality?.ids,revisions:t.spec.quality?.revisions,
              state:t.state,tries:t.tries,error:t.error,queued:t.created,sections:t.spec.sections,anchors:t.spec.anchorIds,
              output:saved&&["group","group-join","quality-group"].includes(t.spec.phase)?{
                read:saved.read,used:saved.used,gaps:saved.gaps,parts:saved.parts,declaredRead:saved.declaredRead,
                facts:saved.facts?.length,
              }:saved&&quality&&t.spec.phase==="organize"?organization(saved,selected):saved};
          }),
          timeline,attempts,held:selected.held,reviewHolds,summaryHolds,stopped});
      }
      const layers=records.map(t=>({id:t.id,phase:t.spec.phase,state:t.state,tries:t.tries}));
      const running=layers.some(t=>["queued","claimed","sent"].includes(t.state))||Boolean(quality&&!selected.finished&&!stopped);
      const hasBank=!!visibleBank?.length,hasSummary=visibleSummary.length>0;
      const latestBank=records.findLast(t=>t.spec.phase==="pool");
      const canonical=new Set(latestBank?.spec.deps??[]);
      const organizer=quality?records.findLast(t=>t.spec.phase==="organize"&&t.state==="done"):undefined;
      const catalogGaps = organizer?.output ? organization(JSON.parse(organizer.output),selected).gaps.length>0 :
        records.some(t=>t.spec.phase==="catalog-seal"&&t.output&&JSON.parse(t.output).gaps?.length);
      const knowledgeGaps=!!summary?.spec.strictOutput&&records.some(t=>
        t.spec.phase==="quality-group"&&t.output&&JSON.parse(t.output).gaps?.length);
      const incompleteSummary=!!summary?.spec.strictOutput&&(summary.id==="Summary:citable"||catalogGaps||knowledgeGaps||
        summary.spec.deps.some(id=>{const part=records.find(t=>t.id===id);return part?.state!=="done"||part.error==="summary-partial-source";}));
      const plannedRoles=quality?.roles.filter(role=>role.target>0).map(role=>role.role)??["Q01","Q02","Q03","Q04","Q05"];
      const missingRole=selected.source.workflow&&selected.kind==="quiz"&&
        plannedRoles.some(role=>!visibleBank?.some(question=>question.role===role));
      const unknown=selected.source.workflow&&layers.some(t=>t.state==="unknown");
      const versions=new Map(records.map(t=>[t.id.replace(/-r1$/,""),t]));
      const missingParts=selected.source.workflow&&[...versions.values()]
        .filter(t=>t.state==="done"&&t.spec.phase==="group-join")
        .some(t=>{
          const output=JSON.parse(t.output!);
          return output.gaps?.length||output.parts?.some((part:{completed:boolean})=>!part.completed);
        });
      const effective=selected.source.workflow?[...new Map(layers.map(t=>[t.id.replace(/-r1$/,""),t])).values()]:layers;
      const superseded=new Set(quality?["D02","D04","Summary"].filter(stage=>records.some(t=>t.id===stage+"-recover"&&t.state==="done"&&
        !records.some(next=>next.id===stage+"-recover-context"&&next.state!=="done"))):[]);
      const partial=effective.some(t=>!superseded.has(t.id)&&(canonical.has(t.id)||selected.source.workflow)&&["failed","unknown"].includes(t.state))||
        !hasSummary||incompleteSummary||missingRole||catalogGaps||knowledgeGaps||unknown||missingParts||Boolean(quality?.held)||reviewHolds.length>0||summaryHolds.length>0;
      const outcome=running?"running":stopped?"stopped":selected.kind==="summary"&&hasSummary?(partial?"partial":"ready"):
        hasBank?(partial?"partial":"ready"):"held";
      const history=selected.bank ? db.prepare(
        "SELECT question,score,at FROM study_v3_practice WHERE op=? ORDER BY at DESC LIMIT 300").all(selected.id) : undefined;
      if (selected.finished) event(db,owner,selected.id,"study_result_available",
        selected.id+"-"+selected.finished,visibleBank?.length??null,null,"reader");
      const cites=new Map(selected.source.sections.flatMap(s=>s.anchors.map(a=>[a.id,a.page] as const)));
      return Response.json({id:selected.id,state:outcome,layers,started:selected.created,finished:selected.finished,quality,mechanical,sourceRevision:selected.md5,
        canAddQuiz:false,
        studyProducts:quality?{quiz:selected.kind==="summary"?"not-requested":hasBank?"available":selected.finished?"held":"pending",
          summary:hasSummary?(incompleteSummary?"partial":"available"):summaryProgress&&["done","failed","unknown"].includes(summaryProgress.state)||
            selected.finished&&!summaryProgress?"held":"pending"}:undefined,
        summary:visibleSummary.map(t=>({text:t.text,pages:[...new Set(t.sources.map(s=>cites.get(s)))]})),
        questions:visibleBank?.map(q=>({id:q.id,stem:q.stem,format:q.format,count:q.count,role:q.role,
          options:orderedOptions(q,"reader").map(({id,text})=>({id,text}))})),
        held:(selected.held?.length??0)+reviewHolds.length,reviewHeld:reviewHolds.length,history,canStop:!!selected.source.workflow&&running&&!stopped,
        canSummarizeSaved:false,canContinue:false});
    });
  });
}

export {study as GET,study as POST};

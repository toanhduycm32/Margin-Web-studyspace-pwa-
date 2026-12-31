import { saveReceipt,readReceipt } from "./section-quiz-runtime-store";
import { status as jobStatus, subject, type Ticket } from "./section-quiz-runtime-store";
import { freshDecisionWork } from "../shared/section-quiz";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { isDecisionWork } from "../shared/section-quiz";
import type { Progress, SectionRequest, Shard } from "../shared/section-quiz";
import { isSourceBoundWork } from "../shared/section-quiz";
import type { ArtifactRecord, ProfessionalNote, SignedMap } from "../shared/types";
import { AppError,ModelOutputExhausted } from "./errors";
import { signMap,verifyMap } from "./crypto";
import { listAppData,readAppData } from "./google";
import { digestOf as hash } from "./chapter-knowledge";
import { DailyQuotaError, withAiAdmission } from "./ai-admission";
import { dispatchProvider,providerCooldownError } from "./provider-dispatch";
import { sendSectionRequest } from "./nvidia";
import { sectionKnowledgeEvidence,getArtifact,publishedGeneration,saveArtifact,sectionOperation } from "./store";
import { type Attempt,type Chain,type Head,type Owner,anchor,append,authorize,hold,ledger } from "./section-quiz-store";
import { linkedWork,graph,indexSource,publication,type Index,type Unit } from "./section-quiz";
import { disclosesAnswer,withoutAnswerSuffix } from "./section-quiz-roles";
import { parseEnvelope,wire } from "./section-quiz-provider";
import { loadClinicalAppraisal } from "./section-quiz-clinical";

const executing = new Set<string>();
const titles: Record<string,string> = { section:"Đọc mục",organize:"Xếp nhóm",group:"Đối chiếu nhóm",
  integrate:"Tổng hợp tài liệu",write:"Soạn câu hỏi",blind:"Giải độc lập",review:"Đối chiếu bằng chứng",duplicate:"Kiểm tra trùng lặp" };
const retryAt = (a: Attempt) => a.nextAt || 0;
const unknown = "Chưa xác nhận lượt gửi. Giữ nguyên và đối soát yêu cầu gốc, không gửi lại.";

export function reduceLedger(head: Head,c: Chain) {
  const shards = new Map<number,Shard>(), answers = new Map<string,unknown>(), current = new Map<string,Attempt>();
  const pending = new Map<string,Attempt>(), counts = new Map<string,number>();
  const unresolved = new Map<string,Attempt>(), resolved=new Map<string,Attempt>();
  let command:string|undefined;
  let cancelled = false, reservations = 0, sends = 0;
  let seal: { manifest:string; maps:SignedMap[] } | undefined;
  for (const row of c.rows) {
    const e = row.event, own = row.operation === head.id;
    if (e.kind === "shard") {
      if (hash(e.shard) !== head.sectionQuiz.shards[e.shard.index] || shards.has(e.shard.index)) throw hold();
      shards.set(e.shard.index,e.shard);
    }
    if (own && e.kind === "seal") { if (seal) throw hold(); seal = e; }
    if (own && (e.kind === "cancel" || e.kind === "resume")) {cancelled = e.kind === "cancel"; command=e.command;}
    if (e.kind !== "attempt" && e.kind!=="reconciled") continue;
    const a = e.value;
    if (e.kind==="reconciled" && a.state!=="committed")throw hold();
    if (a.state === "armed") {
      if (row.sequence !== a.fence || pending.has(a.attempt) ||
          a.units.some(k => answers.has(k) || ["armed","unknown","rejected"].includes(current.get(k)?.state || ""))) throw hold();
      pending.set(a.attempt,a);
      if (own) reservations++;
      for (const key of a.units) counts.set(key,(counts.get(key) || 0)+1);
    } else {
      const late=e.kind==="reconciled";
      const arm = late ? unresolved.get(a.attempt) : pending.get(a.attempt);
      if(late && (a.state!=="committed" || !a.answers || !a.sent || !arm?.sent || Object.keys(a.answers).length!==a.units.length)) throw hold();
      if (!arm || a.stage!==arm.stage || arm.bytes!==a.bytes || arm.output!==a.output || arm.work !== a.work || arm.fence !== a.fence || arm.task !== a.task || !isDeepStrictEqual(arm.units,a.units) ||
          c.rows[arm.fence].operation !== row.operation || a.answers && hash(a.answers) !== a.result) throw hold();
      pending.delete(a.attempt);
      if(late){unresolved.delete(a.attempt);resolved.set(a.attempt,a);}
      else if(a.state==="unknown") unresolved.set(a.attempt,a);
      if (own && !late && a.sent) sends++;
      for (const [k,v] of Object.entries(a.answers || {})) {
        if (!a.units.includes(k) || answers.has(k) || !["committed","exhausted"].includes(a.state)) throw hold();
        answers.set(k,v);
      }
    }
    for (const k of a.units) current.set(k,a);
  }
  const ownAttempt=(a:Attempt)=>c.rows[a.fence]?.operation===head.id;
  const arms=[...pending.values()].filter(ownAttempt);
  const inFlight=arms.filter(a=>executing.has(a.attempt)).length;
  const uncertain=arms.length-inFlight+[...unresolved.values()].filter(ownAttempt).length;
  return { shards,answers,current,counts,cancelled,reservations,sends,seal,command,inFlight,uncertain,unresolved,resolved,arms };
}

// Only a signed server receipt for the exact physical attempt can resolve
// ambiguous work. No HTTP route mints receipts or accepts client settlements.
export async function reconcileReceipt(owner:Owner, head:Head, result:Attempt, signature:string, guard?:()=>void) {
  if(!["committed","exhausted"].includes(result.state) || !result.sent || !result.answers ||
    !result.units.length || hash(result.answers)!==result.result ||
    Object.keys(result.answers).some(k=>!result.units.includes(k)) ||
    result.state==="committed" && !isDeepStrictEqual(Object.keys(result.answers).sort(),result.units.slice().sort()) ||
    !verifyMap(["provider-receipt-v1",owner.sub,head.id,head.sectionQuiz.scope,result],signature))throw hold();
  guard?.();
  await authorize(owner,head);
  const c=await ledger(owner,anchor(head),true), state=reduceLedger(head,c);
  const row=c.rows[result.fence];
  if(row?.operation!==head.id || row.event.kind!=="attempt" || row.event.value.state!=="armed")throw hold();
  const arm=row.event.value;
  if(arm.attempt!==result.attempt || arm.bytes!==result.bytes || arm.output!==result.output ||
     arm.work!==result.work || arm.stage!==result.stage || arm.task!==result.task ||
     !isDeepStrictEqual(arm.units,result.units))throw hold();
  if(c.rows.some(r=>r.operation===head.id && (r.event.kind==="attempt" || r.event.kind==="reconciled") &&
    isDeepStrictEqual(r.event.value,result)))return;
  guard?.();
  if(state.arms.includes(arm))await settle(owner,head,result,guard);
  else {
    const prior=state.unresolved.get(result.attempt);
    if(!prior?.sent || prior.fence!==arm.fence || result.state!=="committed" ||
      !await append(owner,head,c,{kind:"reconciled",value:result},guard))throw hold();
  }
  guard?.();
  const verified=reduceLedger(head,await ledger(owner,anchor(head),true));
  if(!isDeepStrictEqual(verified.current.get(arm.units[0]),result))throw hold();
}

export async function recoverReceipts(owner:Owner, head:Head, guard:()=>void) {
  guard();
  await authorize(owner,head);
  const chain=await ledger(owner,anchor(head),true), state=reduceLedger(head,chain);
  if(state.inFlight)throw hold(unknown);
  for(const pending of [...state.arms,...state.unresolved.values()]){
    if(chain.rows[pending.fence]?.operation!==head.id)continue;
    guard();
    const receipt=readReceipt(owner.sub,head.id,head.sectionQuiz.scope,pending.attempt);
    if(receipt)await reconcileReceipt(owner,head,receipt.result,receipt.signature,guard);
  }
  await authorize(owner,head);
  const last=reduceLedger(head,await ledger(owner,anchor(head),true));
  guard();
  return {unknown:last.uncertain,inFlight:last.inFlight}; // The worker repeats this check before CAS.
}

function commandHeld(job:Ticket|null){
  return !!job && (job.state==="unknown" || job.state==="cancel_pending" || job.state==="cancelled" || job.command!=null);
}

export function disposition(state:ReturnType<typeof reduceLedger>,job:Ticket|null,v2:boolean,published:boolean) {
  const publication=published?"published":state.seal?"sealed":"none";
  const canReportPublication=published || publication==="sealed" && !commandHeld(job) && !state.cancelled;
  const stopping=job?.state==="cancel_pending" || job?.state==="cancelled";
  const agreed=state.cancelled && (!v2 || stopping && !!job?.command && state.command===job.command);
  const status=state.uncertain || job?.state==="unknown"?"unknown":state.inFlight?"running":canReportPublication?publication:
    agreed?"cancelled":state.cancelled||stopping||job?.command!=null?"cancel_pending":job?.state==="published"?"paused":job?.state||"active";
  return {status,publicationState:publication,inFlight:state.inFlight,unknown:state.uncertain,
    control:job?.state || null,command:state.command, fence:job?.fence||0,generation:job?.generation||0};
}

// Only previously signed, attributable, current professional records are eligible.
// This local profile never searches or accepts a professional note from the browser.
async function approvedNotes(owner: Owner, head: Head, index: Index) {
  if (!head.quizBudget.academic!.clinicalTargets.some(Boolean)) return [];
  // V2 admits clinical material only through its independent, pinned appraisal.
  if (head.sectionQuiz.version==="section-v2") return [];
  const page=await listAppData(owner.accessToken,{kind:"map",documentId:head.documentId,pageSize:50,orderBy:"createdTime desc"});
  const files=page.files || [];
  const notes: ProfessionalNote[] = [];
  for (const f of files.filter(f => f.appProperties?.sourceMd5 === head.sourceMd5)) {
    const {map,signature} = await readAppData<SignedMap>(owner.accessToken,f.id);
    if (!map || map.subject !== owner.sub || map.documentId !== head.documentId || map.sourceMd5 !== head.sourceMd5 ||
        map.schema !== 3 || !signature || !verifyMap(map,signature)) continue;
    for (const n of map.academic?.notes || []) {
      const age = Date.now() - Date.parse(n.reviewedAt || "");
      if (age >= 0 && age <= 90*86400000 && n.license && n.agreement !== "conflicts" && n.applicability && n.support &&
          /^https:\/\//.test(n.url) && n.pdfQuote?.length >= 12 &&
          index.spans.some(s => s.page >= n.startPage && s.page <= n.endPage && s.text.includes(n.pdfQuote)))
        notes.push({ ...n,id:hash(n) });
    }
  }
  return [...new Map(notes.map(n => [n.id,n])).values()].sort((a,b)=>a.id.localeCompare(b.id));
}

async function clinicalAppraisal(owner:Owner,head:Head) {
  const {clinicalAppraisal:pin,revision,inventory}=head.sectionQuiz;
  return pin ? loadClinicalAppraisal(pin,{subject:owner.sub,documentId:head.documentId,sourceMd5:head.sourceMd5,
    revision,operationId:head.id,inventory},head.startedAt) : undefined;
}

const indexes = new Map<string,Index>();
export function sealedVersion(head:Head,maps:SignedMap[]) {
  if(!Array.isArray(maps) || !maps.length || maps.length!==head.quizBudget.ranges.length ||
    maps.some(({map,signature},i)=>!map || !signature || !verifyMap(map,signature) ||
      map.chunkIndex!==i || map.chunkCount!==maps.length || map.operationId!==head.id ||
      map.subject!==head.subject || map.documentId!==head.documentId || map.sourceMd5!==head.sourceMd5))throw hold();
  const version=head.sectionQuiz.workVersion;
  if(version!==undefined && (!isDecisionWork(version) || head.sectionQuiz.version!=="section-v2"))throw hold();
  if(version===undefined && maps.every(({map})=>map.assessmentWorkVersion===undefined &&
      map.academic?.chapterGoals===undefined && map.academic?.priorityCoverage===undefined &&
      map.planningLimitations===undefined))return "legacy";
  if(head.sectionQuiz.version==="section-v2" && maps.every(({map})=>map.assessmentWorkVersion===(version??linkedWork) &&
      Array.isArray(map.academic?.chapterGoals) && Array.isArray(map.academic?.priorityCoverage) &&
      Array.isArray(map.planningLimitations)))return "linked";
  throw hold();
}
const currentWriter = (head:Head) => head.sectionQuiz.version==="section-v2" && head.sectionQuiz.workVersion===freshDecisionWork;

async function checkedGraph(owner:Owner,head:Head,index:Index,state:ReturnType<typeof reduceLedger>,
  seal=state.seal) {
  const notes=await approvedNotes(owner,head,index);
  const history={legacy:!!seal && sealedVersion(head,seal.maps)==="legacy",
    current:state.current,counts:state.counts,clinical:await clinicalAppraisal(owner,head)};
  const strict=graph(head,index,state.answers,notes,history);
  if (strict.ready || !seal || !currentWriter(head) || !history.clinical?.some(n=>n.role==="Q05")) return strict;
  // Reproduce old proofs only for an already stored, signed bank. A seal alone
  // must never let an unsaved generation use the former admission rule.
  const bank=await publishedGeneration(owner.accessToken,head);
  if (!bank || bank.sectionProof?.scope!==head.sectionQuiz.scope ||
      bank.sectionProof.manifest!==seal.manifest) return strict;
  return graph(head,index,state.answers,notes,{...history,publishedManifest:seal.manifest});
}

async function inspect(owner: Owner,head: Head,c: Chain,cold = false) {
  const state = reduceLedger(head,c);
  const progress: Progress = { sequence:c.rows.length,received:[...state.shards.keys()],stage:"Đang lưu nguồn",
    done:state.shards.size,total:head.quizBudget.ranges.length,pending:true,tasks:[] };
  if(state.inFlight) progress.blocked="Còn lượt gửi đang thực hiện.";
  if(state.uncertain) {
    progress.blocked=unknown;
    progress.tasks.push({stage:"Đối soát",state:"unknown",id:head.id});
  }
  if (state.cancelled) {
    progress.blocked ||= "Đang giữ lệnh dừng. Kiểm tra trạng thái trước khi tiếp tục.";
    progress.tasks.push({stage:"Lượt tạo",state:"cancelled",id:head.id});
  }
  if (state.shards.size !== head.quizBudget.ranges.length) return { state,progress };
  const key = head.sectionQuiz.scope;
  let index = !cold && indexes.get(key);
  if (!index) {
    index = await indexSource(head,[...state.shards.values()].sort((a,b) => a.index-b.index));
    if (indexes.size >= 4) indexes.delete(indexes.keys().next().value!);
    indexes.set(key,index);
  }
  const g = await checkedGraph(owner,head,index,state);
  progress.done = g.passed.length;
  progress.total = head.quizBudget.total;
  progress.stage = titles[g.pending[0]?.stage] || "Đối chiếu ngân hàng";
  const now = Date.now();
  for (const p of g.pending) {
    const a = state.current.get(p.key);
    let status: string = a?.state || "queued";
    if (a?.state === "armed") status = (executing.has(a.attempt)) ?
      "streaming" : "unknown";
    if (status === "unknown") progress.blocked = unknown;
    else if (status === "rejected" || (state.counts.get(p.key) || 0) >= 3 && a?.state !== "armed")
      progress.blocked = "Đã hết lượt hoặc bị từ chối. Kiểm tra giới hạn và chứng cứ trước khi tiếp tục.";
    if (a?.nextAt && a.nextAt > now) progress.nextAt = Math.min(progress.nextAt || Infinity,a.nextAt);
    progress.tasks.push({id:p.key,stage:titles[p.stage],state:status});
  }
  if (g.pending.some(p => {
    const a = state.current.get(p.key);
    return !a || ["throttled","exhausted"].includes(a.state) && retryAt(a) <= now;
  })) delete progress.nextAt;
  if (!g.pending.length && !g.ready || head.sectionQuiz.version!=="section-v2" && index.gaps.length) progress.blocked ||= g.held[0] || "Còn mục tiêu chưa được kiểm chứng.";
  if (g.ready && state.seal && !state.cancelled && !state.uncertain && !state.inFlight) {
    progress.manifest = state.seal.manifest;
    delete progress.pending;
  } else if (!g.ready && state.reservations >= 1000)
    progress.blocked ||= "Đã hết ngân sách của lượt này. Lưu tiến độ để đối soát.";
  if (!state.seal && !progress.blocked && currentWriter(head) &&
      ([...g.drafts.values()].some(disclosesAnswer) || g.ready && g.passed.some(p=>disclosesAnswer(p.question))))
    progress.blocked = "Câu hỏi có dấu hiệu lộ đáp án. Đã dừng trước khi công bố.";
  return { state,progress,g };
}

async function settle(owner: Owner, head: Head, result: Attempt, guard?:()=>void) {
  for (let race=0; race<12; race++) {
    await authorize(owner,head);
    const c = await ledger(owner,anchor(head)), state = reduceLedger(head,c);
    const current = state.current.get(result.units[0]);
    if (!current || current.attempt !== result.attempt || current.fence !== result.fence) throw hold();
    if (current.state !== "armed") {
      if (isDeepStrictEqual(current,result)) return;
      throw hold();
    }
    guard?.();
    if (await append(owner,head,c,{kind:"attempt",value:result},guard)) return;
  }
  throw hold(unknown);
}

async function advance(owner: Owner,head: Head,signal: AbortSignal, guard?: () => void, remember?:(pin:SealPin)=>void) {
  const c = await ledger(owner,anchor(head));
  const { state,progress,g } = await inspect(owner,head,c);
  if(state.seal && remember){
    const pin=sealIdentity(head,c);
    if(!pin)throw hold();
    remember(pin);
  }
  if (state.seal && !progress.manifest) throw hold("Nguồn hoặc bằng chứng đã đổi. Hãy đối soát bản đã lưu.");
  if (!g || progress.blocked || state.seal || progress.nextAt) return progress;
  if (g.ready) {
    const {manifest,maps} = publication(head,g);
    guard?.();
    await authorize(owner,head);
    const cold=await ledger(owner,anchor(head),true);
    if(cold.previous!==c.previous || !isDeepStrictEqual(cold.rows,c.rows))throw hold();
    const current=reduceLedger(head,cold);
    if(current.cancelled || current.uncertain || current.inFlight || current.seal || g.pending.length)throw hold();
    guard?.();
    await append(owner,head,cold,{kind:"seal",manifest,maps},guard);
    guard?.();
    const winner=sealIdentity(head,await ledger(owner,anchor(head),true));
    if(!winner || winner.manifest!==manifest)throw hold();
    remember?.(winner);
    return;
  }
  const eligible = g.pending.filter(p => {
    const a = state.current.get(p.key);
    return !a || ["exhausted","throttled"].includes(a.state) && retryAt(a) <= Date.now();
  });
  const first = eligible[0];
  if (!first) return progress;
  const blindPair=first.stage==="blind" && head.sectionQuiz.workVersion===freshDecisionWork;
  const mayPair=guard && !state.inFlight && state.reservations<999 && head.sectionQuiz.version==="section-v2" &&
    isSourceBoundWork(head.sectionQuiz.workVersion) && (first.stage==="section" || blindPair) &&
    process.env.MARGIN_LOCAL_PARALLEL_SECTIONS==="1";
  const selected=new Set<string>();
  const cooldown = providerCooldownError();
  if (cooldown) return { ...progress,nextAt:Date.now()+(cooldown.retryAfterMs || 20000) };
  function prepareBatch(leader:Unit) {
    const round = state.counts.get(leader.key) || 0;
    const batch = eligible.filter(p => p.stage===leader.stage && p.batch===leader.batch && p.linked===leader.linked &&
      !selected.has(p.key) && (state.counts.get(p.key) || 0)===round).slice(0,round ? 1 : 4);
    function prepare() {
      while (true) {
        try { return wire(batch,round); }
        catch(error) { if (batch.length===1) throw error; batch.pop(); }
      }
    }
    const payload=prepare(), units=batch.map(u=>u.key);
    for(const key of units){
      if(selected.has(key))throw hold();
      selected.add(key);
    }
    return {leader,round,units,batch,...payload};
  }
  const primary=prepareBatch(first);
  const peer=mayPair && eligible.find(u=>u.stage===first.stage && u.linked===first.linked &&
    !selected.has(u.key) && (state.counts.get(u.key)||0)===primary.round && (blindPair || u.batch!==first.batch));
  const second=peer && prepareBatch(peer);
  async function sendBatch({leader,round,units,batch,request,work,bytes,output}:ReturnType<typeof prepareBatch>) {
    const task=hash([head.sectionQuiz.scope,leader.stage,units]), attempt=randomUUID();
    const permits=(chain:Chain)=>{
      if(signal.aborted)return false;
      if(!second)return chain.previous===c.previous;
      const live=reduceLedger(head,chain);
      return live.reservations<1000 && !live.cancelled && !live.seal && !live.uncertain && units.every(key=>{
        const prior=live.current.get(key);
        return !live.answers.has(key) && (live.counts.get(key)||0)===round &&
          (!prior || ["exhausted","throttled"].includes(prior.state) && retryAt(prior)<=Date.now());
      });
    };
    await withAiAdmission(owner,reserve => dispatchProvider(async () => {
      // A sibling can win the next append, but its arm never authorizes this batch.
      let latest=await ledger(owner,anchor(head));
      if(!permits(latest))return;
      await authorize(owner,head);
      guard?.();
      const proposal = ():Attempt => ({task,work,stage:leader.stage,attempt,fence:latest.rows.length,units,state:"armed",bytes,output});
      const release=await reserve(signal);
      executing.add(attempt);
      let sent=false;
      try {
        let arm:Attempt|undefined;
        for(let race=0;race<(second?4:1);race++){
          if(second)latest=await ledger(owner,anchor(head));
          if(!permits(latest))break;
          const candidate=proposal();
          guard?.();
          if(await append(owner,head,latest,{kind:"attempt",value:candidate},guard)){arm=candidate;break;}
        }
        if(!arm){ if(release)await release();return; }
        let result:Attempt;
        try {
          await authorize(owner,head);
          const reopened=await ledger(owner,anchor(head));
          const check=reduceLedger(head,reopened);
          const row=reopened.rows[arm.fence];
          if(row?.operation!==head.id || row.event.kind!=="attempt" || !isDeepStrictEqual(row.event.value,arm) ||
            check.cancelled || check.uncertain || check.seal || signal.aborted ||
            units.some(key=>!isDeepStrictEqual(check.current.get(key),arm)))throw hold();
          let raw:string,partial=false;
          guard?.();
          try { raw=await sendSectionRequest(request,attempt,()=>{
            guard?.();
            if(signal.aborted)throw hold();
            sent=true;
          },signal); }
          catch(e){if(!(e instanceof ModelOutputExhausted))throw e;raw=e.partialContent;partial=true;}
          const parsed=parseEnvelope(raw,units,partial);
          const answers=JSON.parse(JSON.stringify(parsed.answers)) as Record<string,unknown>;
          const corrections:NonNullable<Attempt["corrections"]> = [];
          if (parsed.status!=="held" && currentWriter(head) && leader.stage==="write") {
            for (const {key,input} of batch) {
              if (!Object.hasOwn(answers,key)) continue;
              const before=answers[key], cleaned=withoutAnswerSuffix(before,input);
              if (!cleaned) continue;
              answers[key]=cleaned;
              corrections.push({unit:key,kind:"answer-suffix",before:hash(before),after:hash(cleaned)});
            }
          }
          result=parsed.status==="held" ? {...arm,sent,state:"rejected",reason:parsed.reason} :
            {...arm,sent,answers,result:hash(answers),state:parsed.status,...(corrections.length ? {corrections} : {}),
              ...(parsed.status==="exhausted" ? {reason:parsed.reason} : {})};
        } catch(e) {
          const reason=e instanceof AppError ? e.code || "hold" : "unknown";
          const throttle=reason==="PROVIDER_THROTTLED" || reason==="PROVIDER_COOLDOWN";
          result={...arm,sent,reason,state:throttle ? "throttled" :
            !sent || ["PROVIDER_ACCESS","PROVIDER_CREDITS","PROVIDER_REJECTED"].includes(reason) ? "rejected" : "unknown",
            ...(throttle ? {nextAt:Date.now()+((e as AppError).retryAfterMs || 20000)+Math.floor(Math.random()*500)} : {})};
        }
        if(guard && result.sent && result.answers){
          saveReceipt(owner.sub,head.id,head.sectionQuiz.scope,result);
          const saved=readReceipt(owner.sub,head.id,head.sectionQuiz.scope,attempt);
          if(!saved || !isDeepStrictEqual(result,saved.result))throw hold(unknown);
        }
        if(!sent && release)await release();
        await settle(owner,head,result,guard);
      } finally { executing.delete(attempt); }
    },signal,attempt),{section:true,operationId:head.id,phase:leader.stage,promptRevision:head.sectionQuiz.workVersion??head.sectionQuiz.proof,taskId:task,estimatedOutputTokens:output});
  }
  if(second){
    // Keep the same worker claim until both owned batches have finished.
    const outcomes=await Promise.allSettled([sendBatch(primary),sendBatch(second)]);
    const failed=outcomes.find(outcome=>outcome.status==="rejected" && !(outcome.reason instanceof DailyQuotaError)) ??
      outcomes.find(outcome=>outcome.status==="rejected");
    if(failed?.status==="rejected")throw failed.reason;
  }else await sendBatch(primary);
  // The worker returns only a claim receipt. Its next tick reopens the signed
  // successor before deciding what to send. Browser status always reads it live.
  if (guard) return progress;
}

async function open(owner: Owner,r: SectionRequest) {
  if (r.kind !== "quiz") throw hold();
  return authorize(owner,await sectionOperation(owner.sub,owner.accessToken,{ id:r.operationId,
    documentId:r.documentId,sourceMd5:r.sourceMd5,kind:r.kind }));
}

type JournalPublication = {
  bank: ArtifactRecord;
  revision: string;
  allocation?: { planned: number; published: number };
};

export async function sectionJournal(owner: Owner, scope: Pick<SectionRequest,"documentId"|"sourceMd5"|"operationId">,
  after: number, verifyView?: (publication: JournalPublication | null) => void) {
  // A retry is allowed only after two valid, different job snapshots.
  // Keep authorization and every cold ledger read inside this boundary.
  const changed=()=>hold("Trạng thái vừa đổi. Đọc lại nhật ký.");
  const read=async()=>{
    const head=await open(owner,{...scope,kind:"quiz",mode:"section-v1",action:"status"});
    if(head.id!==scope.operationId || head.subject!==owner.sub || head.documentId!==scope.documentId ||
        head.sourceMd5!==scope.sourceMd5)throw hold();
    const v2=head.sectionQuiz.version==="section-v2", who=subject(owner.sub);
    const snapshot=()=>{
      const job=v2 ? jobStatus(who,head.id) : null;
      if(job && (job.owner!==who || job.input.operationId!==head.id || job.input.scope!==head.sectionQuiz.scope ||
        job.input.documentId!==head.documentId || job.input.sourceMd5!==head.sourceMd5 ||
        !Number.isSafeInteger(job.generation) || job.generation<0 || !Number.isSafeInteger(job.fence) || job.fence<0))throw hold();
      return {job};
    };
    const {job}=snapshot();
    const statusOnly=after===Number.MAX_SAFE_INTEGER;
    let chain=await ledger(owner,anchor(head),!statusOnly);
    let state=reduceLedger(head,chain);
    if(statusOnly && state.seal){
      chain=await ledger(owner,anchor(head),true);
      state=reduceLedger(head,chain);
    }
    const pin=state.seal && !state.uncertain && !state.inFlight && !state.cancelled
      ? sealIdentity(head,chain) : undefined;
    const artifact=pin ? await publishedGeneration(owner.accessToken,head) : null;
    let allocation: JournalPublication["allocation"];
    if(artifact && pin){
      if(artifact.sectionProof?.scope!==head.sectionQuiz.scope || artifact.sectionProof.manifest!==pin.manifest)throw hold();
      // This sealed journal already opened the source and read the entire chain cold.
      const verified=await checkColdSeal(owner,{...scope,kind:"quiz",mode:head.sectionQuiz.version,action:"status"},head,chain,pin);
      if(!isDeepStrictEqual(artifact,verified.existing))throw hold();
      if(verified.linked)allocation={planned:head.quizBudget.total,published:verified.count};
    }
    const {job:last}=snapshot();
    const blocked=state.uncertain || state.inFlight || state.cancelled || [job,last].some(commandHeld);
    return {head,chain,state,artifact,allocation,pin,v2,job,last,blocked};
  };
  const forward=(a:Ticket|null,b:Ticket|null)=>!a || !!b && a.id===b.id && a.generation<=b.generation && a.fence<=b.fence;
  const first=await read();
  let result=first;
  if(!isDeepStrictEqual(first.job,first.last)){
    if(first.blocked || !forward(first.job,first.last))throw changed();
    const next=await read();
    if(next.blocked || !isDeepStrictEqual(next.job,next.last) || !forward(first.last,next.job) ||
      !isDeepStrictEqual(first.head,next.head) ||
      !isDeepStrictEqual(first.chain.rows,next.chain.rows.slice(0,first.chain.rows.length)) ||
      first.pin && !isDeepStrictEqual(first.pin,next.pin) ||
      first.artifact && !isDeepStrictEqual(first.artifact,next.artifact))throw changed();
    result=next;
  }
  const {head,chain,state,artifact,job,v2}=result;
  const published=artifact && !result.blocked ? artifact : null;
  await verifyView?.(published ? {bank:published,revision:head.sectionQuiz.revision,allocation:result.allocation} : null);
  const events = [];
  if (after < 0) events.push({sequence:0,at:head.startedAt,kind:"operation_opened"});
  for (const row of chain.rows) {
    const sequence = row.sequence + 1;
    if (sequence <= after || row.operation !== head.id) continue;
    const meta = {sequence,at:new Date(row.at).toISOString()};
    const event = row.event;
    switch (event.kind) {
      case "shard":
        events.push({...meta,kind:"source_received",range:event.shard.index + 1,pageCount:event.shard.pages.length});
        break;
      case "reconciled":
      case "attempt": {
        const attempt = event.value;
        events.push({...meta,kind:event.kind==="reconciled"?"receipt_reconciled":"provider_attempt",stage:attempt.stage,bytes:attempt.bytes,task:attempt.task,fence:attempt.fence,attempt:attempt.attempt,
          state:attempt.state,unitCount:attempt.units.length,sent:attempt.sent ?? null});
        break;
      }
      case "seal":
        events.push({...meta,kind:"bank_sealed"});
        break;
      case "cancel":
      case "resume":
        events.push({...meta,kind:event.kind === "cancel" ? "operation_cancelled" : "operation_resumed"});
        break;
    }
  }
  return {
    schema:1, ...scope, revision:head.sectionQuiz.revision, cursor:chain.rows.length,
    ...disposition(state,job,v2,!!artifact),
    ...(job?.quotaReadyAt===undefined ? {} : {dailyQuota:{resetAt:job.quotaReadyAt,resumable:true}}),
    totals:{plannedRanges:head.quizBudget.ranges.length,availableRanges:state.shards.size,
      plannedQuestions:head.quizBudget.total,reservations:state.reservations,recordedSends:state.sends},
    publication:published ? {kind:"quiz_published",at:published.createdAt,artifactId:published.id,
      questionCount:published.requestedQuestionCount,coveredThroughPage:published.coveredThroughPage} : null,
    events,
  };
}

export async function sectionStep(owner: Owner,r: SectionRequest,signal: AbortSignal, guard?: () => void, expectedScope?: string, command?:string, remember?:(pin:SealPin)=>void) {
  const head = await open(owner,r);
  if (expectedScope && head.sectionQuiz.scope !== expectedScope) throw hold();
  if (r.mode !== head.sectionQuiz.version || r.mode === "section-v2" && !guard && !["status","ingest"].includes(r.action)) throw hold();
  const a = anchor(head);
  if (r.action === "advance") {
    const progress = await advance(owner,head,signal,guard,remember);
    if (progress) return progress;
  } else if (r.action !== "status") {
    const c = await ledger(owner,a);
    const state = reduceLedger(head,c);
    if (!state.seal) {
      if (r.action === "ingest") {
        const s = r.shard;
        if (!s || !Number.isInteger(s.index) || hash(s) !== head.sectionQuiz.shards[s.index]) throw hold();
        if (!state.shards.has(s.index) && !await append(owner,head,c,{ kind:"shard",shard:s }) &&
            !reduceLedger(head,await ledger(owner,a)).shards.has(s.index)) throw hold();
      } else if (r.action === "cancel" || r.action === "resume") {
        if (r.action==="resume" && (state.inFlight || state.uncertain))throw hold();
        if (state.cancelled !== (r.action === "cancel") || command && command!==state.command) {
          const ok=await append(owner,head,c,{kind:r.action,command},guard);
          if(!ok) {
            const actual=reduceLedger(head,await ledger(owner,a,true));
            if(actual.command!==command || actual.cancelled!==(r.action==="cancel"))throw hold();
          }
        }
      } else throw hold();
    }
  }
  return (await inspect(owner,head,await ledger(owner,a))).progress;
}

// The caller pins this identity across every wait. The manifest by itself
// does not identify a particular signed successor or the current tail.
export function sealIdentity(head:Head,c:Chain) {
  const rows=c.rows.filter(r=>r.operation===head.id && r.event.kind==="seal");
  if(!rows.length)return;
  const row=rows[0];
  if(rows.length!==1 || row.event.kind!=="seal" || c.rows[row.sequence]!==row)throw hold();
  const prefix=reduceLedger(head,{...c,rows:c.rows.slice(0,row.sequence+1)});
  const state=reduceLedger(head,c);
  if([state,prefix].some(s=>s.uncertain || s.inFlight || s.cancelled) ||
    c.rows.slice(row.sequence+1).some(r=>r.operation===head.id)) throw hold();
  sealedVersion(head,row.event.maps);
  return {manifest:row.event.manifest,pin:hash([head,row.sequence,row.physical,hash(row),hash(row.event.maps),c.rows.length,c.previous,c.next])};
}

export type SealPin=NonNullable<ReturnType<typeof sealIdentity>>;
export async function checkedSeal(owner:Owner,r:SectionRequest,expected:SealPin,guard?:()=>void) {
  guard?.();
  const head=await open(owner,r);
  guard?.();
  if(r.mode!==head.sectionQuiz.version)throw hold();
  const chain=await ledger(owner,anchor(head),true);
  return checkColdSeal(owner,r,head,chain,expected,guard);
}

async function checkColdSeal(owner:Owner,r:SectionRequest,head:Head,c:Chain,expected:SealPin,guard?:()=>void) {
  guard?.();
  if(!isDeepStrictEqual(expected,sealIdentity(head,c)))throw hold();
  const budget=head.quizBudget;
  const {state,g,progress}=await inspect(owner,head,c,true);
  guard?.();
  if(!g?.ready || !state.seal || expected.manifest!==progress.manifest)throw hold();
  const {maps,questions,review,links,manifest}=publication(head,g);
  if(manifest!==expected.manifest || !isDeepStrictEqual(maps,state.seal.maps) ||
    maps.some(({map,signature})=>!verifyMap(map,signature)))throw hold();
  const count = questions.length;
  const artifact: Omit<ArtifactRecord,"id"|"createdAt"> = {
    schema:2,kind:"quiz",documentId:head.documentId,sourceMd5:head.sourceMd5,completion:"complete",
    generation:{ operationId:head.id,startedAt:head.startedAt },model:head.sectionQuiz.model,modelsUsed:[head.sectionQuiz.model],
    ruleVersion:head.sectionQuiz.proof,knowledgeRefs:[head.knowledge!.id],sections:budget.sections,chunkCount:maps.length,
    coveredThroughPage:budget.pageCount,pageCount:budget.pageCount,readablePages:budget.pageCount,emptyPages:[],
    sectionProof:{ scope:head.sectionQuiz.scope,manifest,links },evidenceMode:"research",assessmentReview:review,
    professionalNotes:g.passed.flatMap(p => p.note ? [p.note] : []),assessedObjectiveIds:links.map(l=>l.slot),
    assessedSectionIds:[...new Set(g.passed.map(p=>p.home.chapter))],requestedQuestionCount:count,
    learningObjectives:g.passed.map(p=>({id:p.slot,concept:p.d.intent,objective:p.d.action,
      sourceExcerpt:p.question.sourceExcerpt,family:p.question.questionFamily})),
    educationalCoverage:{planned:budget.total,covered:count,remaining:[],status:count<budget.total?"incomplete":"complete"},payload:{questions} };
  artifact.sectionSignature=signMap(JSON.parse(JSON.stringify(artifact)));
  const existing=await publishedGeneration(owner.accessToken,head);
  guard?.();
  if (g.publishedManifest && !existing) throw hold();
  if(existing){
    const actual=await getArtifact(owner.accessToken,existing.id);
    guard?.();
    if(!isDeepStrictEqual(existing,actual) ||
      !isDeepStrictEqual(actual,JSON.parse(JSON.stringify({...artifact,id:actual.id,createdAt:actual.createdAt}))))throw hold();
  }
  const latest=await open(owner,r);
  guard?.();
  if(!isDeepStrictEqual(head,latest) || !isDeepStrictEqual(expected,sealIdentity(latest,await ledger(owner,anchor(latest),true))))throw hold();
  guard?.();
  return {head,artifact,existing,linked:g.linked,count};
}

export async function verifySealedPublication(owner: Owner, r: SectionRequest, expectedScope: string) {
  const head=await open(owner,r);
  if(head.sectionQuiz.scope!==expectedScope || r.mode!==head.sectionQuiz.version)throw hold();
  const chain=await ledger(owner,anchor(head),true);
  const pin=sealIdentity(head,chain);
  if(!pin)throw hold();
  await checkColdSeal(owner,r,head,chain,pin);
  return pin;
}

// One synchronous response may consume this exact instance after the final cold read.
// A copy, mutation, other session or a later GET must go back through artifactRead.
type ViewPin={revision:string;allocation?:{planned:number;published:number}};
const finalized=new WeakMap<ArtifactRecord,{owner:Owner;session:string;digest:string;view:ViewPin}>();
export function takeVerifiedBank(bank:ArtifactRecord,owner:Owner & {connectedAt?:string}){
  const proof=finalized.get(bank);
  finalized.delete(bank);
  if(proof && proof.owner===owner && owner.connectedAt && proof.session===hash([owner.sub,owner.connectedAt]) &&
     hash(bank)===proof.digest)return proof.view;
}
export async function finalizeSections(owner: Owner,r: SectionRequest & { manifest:string; maps?: unknown },
  guard?: () => void, expectedScope?:string, expected?:SealPin) {
  if (r.maps !== undefined || !r.manifest || r.mode==="section-v2" && !guard) throw hold();
  guard?.();
  const head=await open(owner,r);
  if(r.mode!==head.sectionQuiz.version || expectedScope && head.sectionQuiz.scope!==expectedScope)throw hold();
  guard?.();
  const chain=await ledger(owner,anchor(head),true);
  const pin=expected ?? sealIdentity(head,chain);
  if(!pin || pin.manifest!==r.manifest)throw hold();
  const checked=await checkColdSeal(owner,r,head,chain,pin,guard);
  const deliver=(bank:ArtifactRecord)=>{
    const {connectedAt}=owner as Owner & {connectedAt?:string};
    if(!guard && connectedAt)finalized.set(bank,{owner,session:hash([owner.sub,connectedAt]),digest:hash(bank),
      view:{revision:head.sectionQuiz.revision,...(checked.linked?{allocation:{planned:head.quizBudget.total,published:checked.count}}:{})}});
    return bank;
  };
  if(checked.existing)return deliver(checked.existing);
  if (currentWriter(head)) {
    const payload=checked.artifact.payload;
    if (!payload || !("questions" in payload) || !Array.isArray(payload.questions) || !payload.questions.length ||
        payload.questions.some(disclosesAnswer)) throw hold();
  }
  guard?.();
  // The store owns physical reservation and immutable replay. A failed
  // acknowledgement can only trigger readback here, never another save.
  let saved:ArtifactRecord|undefined;
  try { saved=await saveArtifact(owner.accessToken,checked.artifact,head.id); }
  catch(error) {
    guard?.();
    const result=await checkedSeal(owner,r,pin,guard);
    if(!result.existing)throw error;
    return deliver(result.existing);
  }
  guard?.();
  const {existing}=await checkedSeal(owner,r,pin,guard);
  if(!existing || !isDeepStrictEqual(saved,existing))throw hold();
  return deliver(existing);
}

// The Summary head pins a verified prefix. Never pass bank items, keys or
// learner attempts to the Summary author, even when its own text overlaps.
type SummaryPin = NonNullable<import("../shared/types").GenerationOperation["sectionReading"]>;
async function readingDigest(owner:Owner,head:Head){
  const sources=await sectionKnowledgeEvidence(owner.sub,owner.accessToken,head);
  if(sources[0]?.revision!==head.sectionQuiz.revision || sources[0]?.md5!==head.sourceMd5)throw hold();
  return hash([head.subject,head.documentId,head.id,head.sectionQuiz.root,head.knowledge,sources]);
}
export async function pinSectionReading(owner: Owner,documentId: string,sourceMd5: string,
  knowledge: NonNullable<Head["knowledge"]>) {
  const { files = [] } = await listAppData(owner.accessToken,{ kind:"generation",documentId,pageSize:100,orderBy:"createdTime desc" });
  for (const f of files) {
    if (f.appProperties?.sourceMd5 !== sourceMd5 || !f.appProperties.operationId) continue;
    const prior = await readAppData<Head>(owner.accessToken,f.id);
    if (prior?.schema !== 2 || !prior.sectionQuiz || prior.subject !== owner.sub || !isDeepStrictEqual(prior.knowledge,knowledge)) continue;
    const head = await authorize(owner,await sectionOperation(owner.sub,owner.accessToken,{
      id:f.appProperties.operationId,kind:"quiz",documentId,sourceMd5 }));
    const chain = await ledger(owner,anchor(head),true);
    const seal = chain.rows.find(r=>r.operation === head.id && r.event.kind === "seal");
    if (!seal || !Number.isFinite(seal.at) || seal.at>Date.now() || Date.now()-seal.at > 30*86400000) continue;
    if(!sealIdentity(head,chain))throw hold();
    return { projection:"required-v1" as const,evidenceDigest:await readingDigest(owner,head),root:head.id,scope:head.sectionQuiz.scope,at:seal.sequence,digest:hash(seal),revision:head.sectionQuiz.revision };
  }
}

export async function summaryProjection(owner: Owner,pin: SummaryPin,documentId: string,sourceMd5: string,
  knowledge: NonNullable<Head["knowledge"]>,start: number,end: number) {
  const head = await authorize(owner,await sectionOperation(owner.sub,owner.accessToken,{ id:pin.root,documentId,sourceMd5,kind:"quiz" }));
  if (head.sectionQuiz.scope !== pin.scope || head.sectionQuiz.revision !== pin.revision || !isDeepStrictEqual(head.knowledge,knowledge)) throw hold();
  const chain = await ledger(owner,anchor(head),true);
  if(!sealIdentity(head,chain))throw hold();
  const row = chain.rows[pin.at];
  if (!row || hash(row) !== pin.digest || row.event.kind !== "seal" || row.operation !== head.id ||
      !Number.isFinite(row.at) || row.at>Date.now() || Date.now()-row.at > 30*86400000) throw hold();
  const state = reduceLedger(head,{...chain,rows:chain.rows.slice(0,pin.at+1)});
  const index = await indexSource(head,[...state.shards.values()].sort((a,b) => a.index-b.index));
  const legacy=sealedVersion(head,row.event.maps)==="legacy";
  const g = await checkedGraph(owner,head,index,state,row.event);
  const checked=publication(head,g);
  if (checked.manifest !== row.event.manifest || !isDeepStrictEqual(checked.maps,row.event.maps)) throw hold();
  if(pin.projection!==undefined){
    if(pin.projection!=="required-v1" || !g.ready || pin.evidenceDigest!==await readingDigest(owner,head))throw incompleteReading();
    const result=requiredProjection(index,g,start,end);
    await authorize(owner,head);
    const live=await ledger(owner,anchor(head),true);
    if(!isDeepStrictEqual(sealIdentity(head,live),sealIdentity(head,chain)) || pin.evidenceDigest!==await readingDigest(owner,head))throw hold();
    return result;
  }
  const local = index.spans.filter(s => s.page >= start && s.page <= end);
  const relevant = [...g.readings.values(),...g.developed.values()].filter(r => r.spans.some(id => local.some(s=>s.id === id)));
  // Legacy Summary pins include every cited span of an in-range reading.
  const sources=legacy ? index.spans : local;
  const readings = relevant.map(({claim,conditions,exceptions,spans}) => ({claim,conditions,exceptions,
    sources:sources.filter(s => spans.includes(s.id)).map(({page,text}) => ({page,text})) }));
  const projection = { readings,overview:g.overview?.overview };
  if (readings.length && Buffer.byteLength(JSON.stringify(projection)) <= 24000) return projection;
}

const incompleteReading=()=>new AppError(409,"Thiếu căn cứ bắt buộc của bản đọc. Giữ tiến độ và đối chiếu lại nguồn.","SECTION_READING_INCOMPLETE");
export function requiredProjection(index:Index,g:Pick<ReturnType<typeof graph>,"readings"|"developed"|"overview">,start:number,end:number) {
  const positions=new Map(index.spans.map(s=>[s.id,s]));
  const local=new Set(index.spans.filter(s=>s.page>=start && s.page<=end).map(s=>s.id));
  const matches=(r:{spans:string[]})=>r.spans.some(id=>local.has(id));
  const entries=[...g.readings].filter(([,r])=>matches(r));
  const linked=new Set([...g.developed].filter(([,r])=>matches(r)).map(([key])=>key));
  const edges=g.overview?.edges ?? [];
  for(const key of linked){
    for(const edge of edges)if(key===edge.from || key===edge.to) {
      linked.add(edge.from);linked.add(edge.to);
    }
  }
  for(const key of linked){
    const r=g.developed.get(key);
    if(!r)throw incompleteReading();
    entries.push([key,r]);
  }
  if(!entries.length || entries.some(([,r])=>r.references.length &&
    ![...linked].some(k=>g.developed.get(k)!.spans.some(id=>r.spans.includes(id)))))throw incompleteReading();
  const ids=new Set<string>();
  const readings=entries.map(([key,{claim,conditions,exceptions,references,spans}])=>{
    for(const id of spans){
      if(!positions.has(id))throw incompleteReading();
      ids.add(id);
    }
    return {key,claim,conditions,exceptions,references,sources:spans};
  });
  const sources=index.spans.filter(s=>ids.has(s.id)).map(({id,page,from,to,text})=>({id,page,from,to,text}));
  const required={readings,sources,relations:edges.filter(e=>linked.has(e.from))};
  const fits=(v:unknown)=>Buffer.byteLength(JSON.stringify(v).replaceAll("<","\\u003c"),"utf8")<=24000;
  if(!fits(required))throw incompleteReading();
  const full={...required,overview:g.overview?.overview};
  return fits(full)?full:{...required,overview:undefined};
}

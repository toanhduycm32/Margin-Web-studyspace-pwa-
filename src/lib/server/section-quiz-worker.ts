import { DailyQuotaError } from "./ai-admission";
import { validIntent } from "../shared/quiz-attempt";
import { isAuthorizedEmail } from "./config";
import type { Session } from "./session";
import { withGoogleTokenRefresh } from "./google";
import { finalizeSections, recoverReceipts, sectionStep, sectionJournal, reduceLedger, verifySealedPublication, type SealPin } from "./section-quiz-controller";
import { authorize, hold, anchor, ledger } from "./section-quiz-store";
import { sectionOperation } from "./store";
import { confirmCancel, verifyGrant, revoke, cancel, claim, current, finish, handoff, healthy, paused, renew, runId, status, subject, type Input } from "./section-quiz-runtime-store";

// A process restart discards all credentials. Only an authenticated reconnect
// can rebind the durable job. Never serialize the map or a session to SQLite.
type Grant = { session: Session; generation: number; publication?: SealPin };
const local = globalThis as typeof globalThis & { marginGrants?: Map<string,Grant> };
const grants = local.marginGrants ??= new Map<string,Grant>();
export function revokeJobs(sub: string) {
  for (const [key,s] of grants) if (s.session.sub === sub) grants.delete(key);
  revoke(subject(sub));
}
type ControlObservation = {
  state:string;
  inFlight:number;
  unknown:number;
  publicationState:string;
  fence:number;
  cursor:number;
  worker:boolean;
  publishing?:boolean;
  elapsedMs?:number;
  dailyQuota?:Awaited<ReturnType<typeof sectionJournal>>["dailyQuota"];
};
export async function control(session: Session, data: Input & { action: string; commandId?:string }, signal: AbortSignal):Promise<ControlObservation> {
  const { documentId, operationId, sourceMd5, action } = data;
  const request = { kind: "quiz", mode: "section-v2", documentId, operationId, sourceMd5 } as const;
  const owner=subject(session.sub),key=runId(owner,operationId);
  // Fence an existing owner-bound job before any remote read can stall.
  let pending:string|undefined;
  if(action==="cancel"){
    if(!validIntent(data.commandId))throw paused();
    const job=status(owner,operationId);
    if(job){
      if(job.input.documentId!==documentId || job.input.sourceMd5!==sourceMd5)throw hold();
      pending=cancel(owner,operationId,job.input,data.commandId);
      if(pending)grants.delete(key);
    }
  }
  const head = await authorize(session, await sectionOperation(session.sub,session.accessToken,
    { id:operationId, documentId, sourceMd5, kind:"quiz" }));
  if (head.sectionQuiz.version !== request.mode) throw hold();
  if(pending && status(owner,operationId)?.input.scope!==head.sectionQuiz.scope)throw hold();
  const input = { operationId, documentId, sourceMd5, scope:head.sectionQuiz.scope };
  const observe=async()=>{
    const snapshot=await sectionJournal(session,{documentId,operationId,sourceMd5},Number.MAX_SAFE_INTEGER);
    const {status:state,inFlight,unknown,publicationState,fence,cursor,command}=snapshot;
    if(state==="cancelled" && command) confirmCancel(owner,operationId,command);
    const worker = healthy();
    const publisher = state==="sealed" && worker && !unknown && !inFlight ? status(owner,operationId) : null;
    const grant = publisher && grants.get(key);
    const now = Date.now();
    const publishing = !!publisher &&
      (publisher.state==="running" && publisher.lease>now || publisher.state==="queued" && !!grant?.publication) &&
      publisher.fence===fence && publisher.generation===snapshot.generation &&
      publisher.input.scope===input.scope && publisher.input.documentId===documentId && publisher.input.sourceMd5===sourceMd5 &&
      grant?.generation===publisher.generation && subject(grant.session.sub)===owner &&
      grant.session.expiresAt>=now+30000 && Date.parse(grant.session.connectedAt)+30*86400000>now &&
      isAuthorizedEmail(grant.session.email);
    const elapsedMs = Math.max(0, now - Date.parse(head.startedAt));
    return {state,inFlight,unknown,publicationState,publishing,fence,cursor,worker,elapsedMs,
      ...(snapshot.dailyQuota?{dailyQuota:snapshot.dailyQuota}:{})};
  };
  if(action==="status")return observe();
  if(action==="cancel"){
    const command=pending??cancel(owner,operationId,input,data.commandId);
    if(command)grants.delete(key);
    if(command)await sectionStep(session,{...request,action},signal,()=>{
      if(status(owner,operationId)?.command!==command)throw paused();
    },input.scope,command);
    return observe();
  }
  if(!healthy() || !["handoff","resume"].includes(action))throw paused();
  const before=status(owner,operationId);
  if(before && (before.input.scope!==input.scope || before.input.documentId!==documentId || before.input.sourceMd5!==sourceMd5))throw hold();
  if(before && (before.state==="running" || before.state==="queued" && grants.get(key)?.generation===before.generation))return observe();
  const guard=()=>{
    signal.throwIfAborted();
    verifyGrant(owner,session.connectedAt);
    const live=status(owner,operationId);
    if (live?.fence!==before?.fence || live?.generation!==before?.generation || live?.command!==before?.command ||
        live?.state!==before?.state || live?.payload!==before?.payload || !isAuthorizedEmail(session.email) ||
        !(session.expiresAt>=Date.now()+30000) || !(Date.parse(session.connectedAt)+30*86400000>Date.now())) throw paused();
  };
  let snapshot=await observe();
  if (action==="resume" && before && !before.command && !snapshot.inFlight &&
      (before.state==="unknown" || before.state==="paused" && snapshot.unknown)) {
    guard();
    await recoverReceipts(session,head,guard);
    guard();
    const verified=reduceLedger(head,await ledger(session,anchor(head),true));
    if (verified.uncertain || verified.inFlight || verified.cancelled) return observe();
    snapshot=await observe();
  }
  if(snapshot.dailyQuota?.resumable===false || snapshot.inFlight || snapshot.unknown || snapshot.state==="cancel_pending" ||
      snapshot.state==="cancelled" && action!=="resume")return snapshot;
  let publication: SealPin | undefined;
  if (snapshot.publicationState==="sealed" && action==="resume" && before &&
      (before.state==="paused" || before.state==="queued" || before.state==="unknown") && !before.command) {
    publication = await verifySealedPublication(session,{...request,action:"status"},input.scope);
    signal.throwIfAborted();
  } else {
    if(snapshot.publicationState!=="none")return snapshot;
    const progress=await sectionStep(session,{...request,action:"status"},signal);
    if(progress.received.length!==head.sectionQuiz.shards.length || progress.tasks.some(t=>t.state==="unknown"))throw hold();
    if(action==="resume" && snapshot.state==="cancelled"){
      if(!before?.command || !validIntent(data.commandId))throw paused();
      await sectionStep(session,{...request,action},signal,guard,input.scope,data.commandId);
    }
  }
  const live=status(owner,operationId);
  if((live?.fence||0)!==(before?.fence||0))return observe();
  guard();
  handoff(owner,input,action==="resume",generation=>grants.set(key,{session,generation,publication}),before?.fence||0,true,before?.generation,session.connectedAt);
  return observe();
}

export async function tick() {
  const t = claim(undefined,(id,generation)=>grants.get(id)?.generation===generation);
  if (!t) return false;
  const grant = grants.get(t.id);
  const session = grant?.session;
  const controller = new AbortController();
  const pulse = setInterval(() => {
    try { renew(t); }
    catch (error) { controller.abort(error); }
  }, 15000);
  pulse.unref();
  const release=()=>{if(grants.get(t.id)?.generation===t.generation)grants.delete(t.id);};
  try {
    if (!session) throw paused();
    const guard = () => {
      current(t);
      if (grants.get(t.id)?.generation !== t.generation || subject(session.sub) !== t.owner ||
        !isAuthorizedEmail(session.email) || session.expiresAt < Date.now()+30000 ||
        !(Date.parse(session.connectedAt) + 30*86400000 > Date.now())) throw paused();
    };
    guard();
    await withGoogleTokenRefresh(session, async () => {
      const { documentId, operationId, sourceMd5 } = t.input;
      // sectionStep reopens and authorizes the current signed head before dispatch.
      guard();
      const request = { kind:"quiz",mode:"section-v2",action:"advance",operationId,documentId,sourceMd5 } as const;
      if (grant?.publication) {
        const bank = await finalizeSections(session,{...request,manifest:grant.publication.manifest},guard,t.input.scope,grant.publication);
        if(finish(t,"published",Date.now(),bank.requestedQuestionCount))release();
        return;
      }
      let sealed: SealPin | undefined;
      const p = await sectionStep(session,request,controller.signal,guard,t.input.scope,undefined,pin=>{sealed=pin;})
        .catch(async error=>{
          if (!(error instanceof DailyQuotaError)) throw error;
          guard();
          const head=await authorize(session,await sectionOperation(session.sub,session.accessToken,
            {id:operationId,documentId,sourceMd5,kind:"quiz"}));
          const chain=await ledger(session,anchor(head),true);
          const state=reduceLedger(head,chain);
          if (state.uncertain || state.inFlight) {
            if (finish(t,"unknown")) release();
            return;
          }
          if (state.cancelled || state.seal) throw paused();
          finish(t,"queued",error.resetAt,null,true);
        });
      if (!p) return;
      guard();
      if (p.manifest) await finalizeSections(session,{...request,manifest:p.manifest},guard,t.input.scope,sealed);
      const head=await authorize(session,await sectionOperation(session.sub,session.accessToken,{id:operationId,documentId,sourceMd5,kind:"quiz"}));
      const state=reduceLedger(head,await ledger(session,anchor(head)));
      const next=state.uncertain?"unknown":p.manifest?"published":state.cancelled||p.blocked?"paused":"queued";
      if(finish(t,next,p.nextAt || Date.now(),p.done) && next!=="queued")release();
    });
  } catch {
    if(finish(t,"paused"))release();
  } finally {
    clearInterval(pulse);
  }
  return true;
}

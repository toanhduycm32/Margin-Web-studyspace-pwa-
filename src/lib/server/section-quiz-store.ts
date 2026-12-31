import { protocol, runtimeRequested, healthy } from "./section-quiz-runtime-store";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { Contract, SectionEnrollment, Shard } from "../shared/section-quiz";
import { decisionWork, enrollmentWork, freshDecisionWork, isDecisionWork, manifestInput } from "../shared/section-quiz";
import type { GenerationOperation, SignedMap } from "../shared/types";
import type { QuizBudget } from "../shared/quiz-budget";
import { MAX_LEARNING_RECORD_BYTES } from "../shared/limits";
import { digestOf } from "./chapter-knowledge";
import { signMap, verifyMap } from "./crypto";
import { AppError } from "./errors";
import { appDataMetadata, createAppData, findAppData, generateAppDataIds, readAppData } from "./google";
import { reserveGeneration } from "./immutable-appdata";
import { loadKnowledge } from "./knowledge-store";
import { checkedPdf } from "./store";
import { NEMOTRON_MODEL } from "./nvidia";
import { requireAcademicProfile, sectionEnabled } from "./academic-profile";
import { selectClinicalAppraisal } from "./section-quiz-clinical";

export type Owner = { sub: string; accessToken: string };
export type Head = GenerationOperation & { sectionQuiz: Contract; quizBudget: QuizBudget };
export const hold = (message = "Chưa xác minh được lượt theo mục. Giữ nguyên tiến độ để đối soát.") =>
  new AppError(409,message,"SECTION_HELD");
export const proof = "section-v1/roles-1/evidence-1/vi-1";
const idOk = (s: string) => /^[a-zA-Z0-9_-]{8,160}$/.test(s);
const isHash = (x: string) => typeof x === "string" && /^[a-f0-9]{64}$/.test(x);
type Pin = Pick<GenerationOperation,"documentId"|"sourceMd5"|"knowledge">;
const binding = (sub: string, pin: Pin, revision: string, inventory: string, operation?: string, workVersion?:Contract["workVersion"],clinicalAppraisal?:string) =>
  digestOf([...(operation ? [protocol, operation] : [proof]),sub,pin.documentId,pin.sourceMd5,revision,pin.knowledge,inventory,NEMOTRON_MODEL,"high",
    ...(workVersion ? [workVersion] : []),...(clinicalAppraisal ? ["clinical-appraisal",clinicalAppraisal] : [])]);

const hasClinicalTargets = (budget: QuizBudget) => !!budget.academic?.clinicalTargets?.some(Boolean);
const matchesFreshAppraisal = (budget: QuizBudget, appraisal?: string) =>
  hasClinicalTargets(budget) === !!appraisal;

// Legacy server callers retain the original contract. Only the fresh route
// chooses the current server capabilities. The wire format never selects work.
type EnrollmentArgs=[owner:Owner,pin:Pin,nonce:string,budget:QuizBudget,input:SectionEnrollment,operation?:string];
export const enroll=(...args:EnrollmentArgs)=>bindEnrollment(decisionWork,...args);
export const enrollFresh=(...args:EnrollmentArgs)=>bindEnrollment(enrollmentWork(),...args);

async function bindEnrollment(marker:typeof decisionWork|typeof freshDecisionWork,owner: Owner, pin: Pin, nonce: string, budget: QuizBudget,
  input: SectionEnrollment, operation?: string): Promise<Contract> {
  const { documentId, sourceMd5 } = pin;
  const v2 = input.version === "section-v2";
  if (runtimeRequested() !== v2 || v2 && (!operation || !healthy())) throw hold("Chưa có worker tương thích. Giữ lượt đang dở.");
  if (!sectionEnabled() || !pin.knowledge || !budget.academic || (!v2 && input.version !== "section-v1") ||
      !Array.isArray(input.shards) || input.shards.length !== budget.ranges.length ||
      !input.shards.every(isHash) || input.inventory !== digestOf(manifestInput(documentId,sourceMd5,budget,input.shards))) throw hold();
  const token = owner.accessToken;
  const file = await checkedPdf(token,documentId);
  const meta = await findAppData(token,"document-" + documentId + ".json",{ unique: true });
  if (file.md5Checksum !== sourceMd5 || !file.version || file.version !== input.revision || meta?.appProperties?.kind !== "document" ||
      meta.appProperties.documentId !== documentId || !idOk(meta.appProperties.publicationRoot || "")) throw hold();
  const workVersion=v2 ? marker : undefined;
  const clinicalAppraisal = v2 && operation && hasClinicalTargets(budget)
    ? await selectClinicalAppraisal({subject:owner.sub,documentId,sourceMd5,revision:file.version,operationId:operation,inventory:input.inventory},nonce)
    : undefined;
  if (input.expectedAppraisal!==clinicalAppraisal) throw hold("Hồ sơ thẩm định đã thay đổi. Hãy mở lại tài liệu.");
  if (workVersion===freshDecisionWork && !matchesFreshAppraisal(budget,clinicalAppraisal)) throw hold();
  const scope = binding(owner.sub,pin,file.version,input.inventory,v2 ? operation : undefined,workVersion,clinicalAppraisal);
  // A distinct assignment in the document tree. Its head, never the bank ID, starts the stream.
  const { headId } = await reserveGeneration(token,{ id: input.version + "-" + scope, documentId, sourceMd5, startedAt: "" });
  return { ...(workVersion ? {workVersion} : {}), ...(clinicalAppraisal ? {clinicalAppraisal} : {}), version: input.version, inventory: input.inventory, shards: input.shards, nonce,
    scope, root: headId, revision: file.version, proof: v2 ? protocol : proof, effort: "high", model: NEMOTRON_MODEL };
}

function checkedHead(owner: Owner, op: GenerationOperation): Head {
  requireAcademicProfile(op);
  const c = op.sectionQuiz;
  if (!sectionEnabled(true) || op.schema !== 2 || op.kind !== "quiz" || !op.quizBudget?.academic ||
      op.subject !== owner.sub || !c || !["section-v1","section-v2"].includes(c.version) || c.proof !== (c.version === "section-v2" ? protocol : proof) || c.model !== NEMOTRON_MODEL || c.effort !== "high" ||
      c.workVersion!==undefined && (c.version!=="section-v2" || !isDecisionWork(c.workVersion)) ||
      c.clinicalAppraisal!==undefined && (c.version!=="section-v2" || !c.workVersion || !isHash(c.clinicalAppraisal)) ||
      c.workVersion===freshDecisionWork && (!c.nonce || !idOk(c.root) || !op.id || !Array.isArray(c.shards) ||
        c.shards.length!==op.quizBudget.ranges.length || !c.shards.every(isHash) ||
        !matchesFreshAppraisal(op.quizBudget,c.clinicalAppraisal)) ||
      c.scope !== binding(owner.sub,op,c.revision,c.inventory,c.version === "section-v2" ? op.id : undefined,c.workVersion,c.clinicalAppraisal) ||
      c.inventory !== digestOf(manifestInput(op.documentId,op.sourceMd5,op.quizBudget,c.shards))) throw hold();
  return op as Head;
}

export async function observeLegacySectionSource(owner: Owner, op: GenerationOperation) {
  const head=checkedHead(owner,op);
  if(head.sectionQuiz.version!=="section-v1")throw hold();
  const file=await checkedPdf(owner.accessToken,head.documentId);
  if(!file.version || !file.md5Checksum)throw hold();
  return { head, version:file.version, sourceMd5:file.md5Checksum };
}

export async function authorize(owner: Owner, op: GenerationOperation): Promise<Head> {
  const head=checkedHead(owner,op);
  const file = await checkedPdf(owner.accessToken,head.documentId);
  if (file.version !== head.sectionQuiz.revision || file.md5Checksum !== head.sourceMd5) throw hold("Bản PDF đã đổi. Hãy mở lại tài liệu.");
  await loadKnowledge(owner,op,op.knowledge!);
  return head;
}

export type Attempt = {
  task: string; work: string; units: string[]; stage: string; attempt: string; fence: number;
  bytes: number; output: number; state: "armed"|"committed"|"throttled"|"unknown"|"rejected"|"exhausted";
  corrections?: {unit:string; kind:"answer-suffix"; before:string; after:string}[];
  sent?: boolean; nextAt?: number; answers?: Record<string,unknown>; reason?: string; result?: string;
};
type Event = { kind: "shard"; shard: Shard } | { kind: "cancel"|"resume"; command?:string } |
  { kind: "attempt"|"reconciled"; value: Attempt } | { kind: "seal"; manifest: string; maps: SignedMap[] };
type Entry = { scope: string; operation: string; sequence: number; previous: string; physical: string;
  next: string; nonce: string; at: number; event: Event; snapshot?: { key: string; physical: string }[] };
type Row = { body: Entry; signature: string };
export type Chain = { rows: Entry[]; next: string; previous: string };
type Anchor = { documentId: string; sourceMd5: string; root: string; scope: string };
export const anchor = (head: Head): Anchor => ({ documentId: head.documentId, sourceMd5: head.sourceMd5,
  root: head.sectionQuiz.root, scope: head.sectionQuiz.scope });
function props(a: Anchor) {
  return { kind: "section-transition", documentId: a.documentId, sourceMd5: a.sourceMd5, operationId: a.scope };
}
const name = (a: Anchor,n: number) => "section-" + a.scope + "-" + n + ".json";
const cache = new Map<string,Chain>();
async function readAt(token: string,a: Anchor,c: Chain) {
  const id = c.next;
  if (!idOk(id)) throw hold();
  const meta = await appDataMetadata(token,id);
  if (!meta) return;
  if (meta.id !== id || meta.name !== name(a,c.rows.length) ||
      Object.entries(props(a)).some(([key,v]) => meta.appProperties?.[key] !== v)) throw hold();
  const { body, signature } = await readAppData<Row>(token,id);
  if (!body || !signature || !verifyMap(body,signature) || body.scope !== a.scope || body.physical !== id ||
      body.previous !== c.previous || body.sequence !== c.rows.length || !idOk(body.next) || body.next === id) throw hold();
  return body;
}

// Cache only verified immutable prefixes. A fresh process walks the signed links.
// The one empty successor is never cached as a grant.
export async function ledger(owner: Owner, a: Anchor, cold = false): Promise<Chain> {
  const key = digestOf([owner.sub,a]);
  const hit = !cold && cache.get(key);
  const c: Chain = hit ? { ...hit, rows: hit.rows.slice() } : { rows: [], next: a.root, previous: a.scope };
  for (;;) {
    const entry = await readAt(owner.accessToken,a,c);
    if (!entry) break;
    if (c.rows.length >= 12000) throw hold();
    c.rows.push(entry);
    c.previous = digestOf(entry);
    c.next = entry.next;
  }
  if (cache.size > 8) cache.delete(cache.keys().next().value!);
  cache.set(key,c);
  return c;
}

export async function reopenSeal(owner: Owner, head: Head, chain: Chain, sequence: number) {
  const row=chain.rows[sequence];
  if (!row || row.operation!==head.id || row.event.kind!=="seal") throw hold();
  // A cached prefix avoids rewriting the history check as a full replay.
  // The publication still depends on a seal that is physically readable now.
  const saved=await readAt(owner.accessToken,anchor(head),{
    rows:chain.rows.slice(0,sequence),next:row.physical,previous:row.previous,
  });
  if(!isDeepStrictEqual(saved,row))throw hold();
}

export async function append(owner: Owner, head: Head, c: Chain, event: Event, guard?:()=>void) {
  const a = anchor(head), token = owner.accessToken, sequence = c.rows.length;
  guard?.();
  const [next] = await generateAppDataIds(token,1);
  if (!idOk(next) || next === c.next) throw hold();
  const body: Entry = { scope: a.scope, operation: head.id, sequence, previous: c.previous, physical: c.next,
    next, nonce: randomUUID(), at: Date.now(), event: JSON.parse(JSON.stringify(event)) };
  if (sequence && sequence % 32 === 0) {
    const refs = new Map<string,string>();
    for (const row of c.rows) {
      const e = row.event;
      if (e.kind === "attempt" || e.kind==="reconciled") for (const unit of e.value.units) refs.set(unit,row.physical);
      else refs.set(e.kind === "shard" ? "page-" + e.shard.index : row.operation,row.physical);
    }
    body.snapshot = Array.from(refs,([key,physical]) => ({ key,physical }));
  }
  const row = { body, signature: signMap(body) };
  if (Buffer.byteLength(JSON.stringify(row)) > MAX_LEARNING_RECORD_BYTES) throw hold("Bản ghi quá lớn. Giữ lại nguồn để chia nhỏ.");
  let creator = false;
  guard?.();
  try {
    const created = await createAppData(token,name(a,sequence),row,props(a),"",c.next);
    creator = created.id === c.next;
  } catch (e) {
    if (e instanceof AppError && e.status < 500 && e.code !== "DRIVE_ID_CONFLICT") throw e;
  }
  const winner = await readAt(token,a,c);
  if (!winner) throw hold();
  if (creator && !isDeepStrictEqual(body,winner)) throw hold();
  // Even a byte-identical winner after a lost ACK conveys no send capability.
  return creator;
}

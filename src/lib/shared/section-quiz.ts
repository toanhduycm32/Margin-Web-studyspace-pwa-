import type { QuizBudget } from "./quiz-budget";

export type Role = "Q01" | "Q02" | "Q03" | "Q04" | "Q05";
export type Shard = { index: number; pages: { page: number; text: string }[] };
// Server-owned. An absent marker preserves the original operation binding.
const previousDecisionWork = "section-v2/goal-link-3";
export const anchoredDecisionWork = "section-v2/goal-link-4";
export const sourceBoundDecisionWork = "section-v2/goal-link-5";
export const decisionWork = "section-v2/goal-link-6";
export const freshDecisionWork = "section-v2/goal-link-7";
export const enrollmentWork = (): typeof decisionWork | typeof freshDecisionWork => freshDecisionWork;
export const isSourceBoundWork = (value: unknown): value is typeof sourceBoundDecisionWork | typeof decisionWork | typeof freshDecisionWork =>
  value === sourceBoundDecisionWork || value === decisionWork || value === freshDecisionWork;
type DecisionWork = typeof previousDecisionWork | typeof anchoredDecisionWork | typeof sourceBoundDecisionWork | typeof decisionWork | typeof freshDecisionWork;
export const isDecisionWork = (value: unknown): value is DecisionWork =>
  value === previousDecisionWork || value === anchoredDecisionWork || isSourceBoundWork(value);
export type Contract = {
  workVersion?: DecisionWork;
  clinicalAppraisal?: string;
  version: "section-v1" | "section-v2"; nonce: string; inventory: string; shards: string[];
  model: string; effort: "high"; proof: string; revision: string; scope: string; root: string;
};
export type ClinicalEnrollment = { nonce:string; operationId:string; inventory:string; appraisal:string };
export type SectionEnrollment = Pick<Contract,"version"|"shards"|"inventory"|"revision"> & { expectedAppraisal?:string };

export type SectionRequest = {
  documentId: string; sourceMd5: string; operationId: string; kind: "quiz"; mode: Contract["version"];
  action: "ingest" | "advance" | "cancel" | "status" | "resume"; shard?: Shard;
};
export type Progress = {
  sequence: number; received: number[]; stage: string; done: number; total: number;
  tasks: { stage: string; state: string; id: string }[];
  blocked?: string; nextAt?: number; manifest?: string; pending?: true;
};

export async function sha(value: unknown) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(value)));
  return Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, "0")).join("");
}
export const manifestInput = (documentId: string, md5: string, budget: QuizBudget, shards: string[]) =>
  ["section-v1", "layout-v2", documentId, md5, budget, shards];

// Largest remainders after one seat per evidenced class when supply permits.
function apportion(n: number, pool: [Role,number][]) {
  const rows = pool.filter(([,w]) => w > 0);
  const seats: Role[] = [];
  if (n >= rows.length) seats.push(...rows.map(([role]) => role));
  const left = n - seats.length, total = rows.reduce((s,[,w]) => s + w, 0);
  const remainder = rows.map(([role,w]) => {
    const x = left * w / total;
    seats.push(...Array<Role>(Math.floor(x)).fill(role));
    return { role, part: x % 1 };
  });
  return seats.concat(remainder.sort((a,b) => b.part - a.part).slice(0,n - seats.length).map(r => r.role));
}
export function reserveRoles(budget: QuizBudget, index: number, text: string) {
  const clinical = budget.academic!.clinicalTargets[index], count = budget.limits[index];
  const across = new Set(budget.ranges.filter(r => !r.excluded).map(r => r.sectionIndex)).size > 1 &&
    /(?:chương|xem thêm|kết hợp|đối chiếu|phối hợp|liên hệ|ngoại lệ|chapter|combine)/iu.test(text.replace(/^.*(?:chương|chapter)\s*\d+.*$/gimu,""));
  const local = (text.match(/chỉ khi|định nghĩa|điều kiện|ngưỡng|provided/giu) || []).length;
  const applied = (text.match(/áp dụng|phân biệt|do đó|nếu|so với|vì vậy|compare/giu) || []).length;
  return [...apportion(count-clinical, [["Q01", 1 + Math.min(2,local)], ["Q02", applied || Number(count > 1)], ["Q03", across ? 2 : 0]]),
    ...apportion(clinical, [["Q04", 1], ["Q05", across ? 2 : 0]])];
}

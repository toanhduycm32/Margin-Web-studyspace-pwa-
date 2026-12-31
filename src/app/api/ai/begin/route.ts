import { isDeepStrictEqual } from "node:util";
import { artifactRead } from "@/lib/server/quiz-view";
import { academicProfile } from "@/lib/server/academic-profile";
import { withSession } from "@/lib/server/session";
import { readJsonBody } from "@/lib/server/body";
import { pinKnowledge } from "@/lib/server/knowledge-store";
import { beginGeneration, publishedGeneration } from "@/lib/server/store";
import { AppError } from "@/lib/server/errors";
import { aiDailyCallLimit } from "@/lib/server/ai-admission";
import type { GenerationIntent, GenerationOperation } from "@/lib/shared/types";
import { ADAPTIVE_QUIZ_PROFILE, BOUNDED_QUIZ_PROFILE, NEMOTRON_COMPACT_PLAN, NEMOTRON_QUIZ_COVERAGE_PLAN } from "@/lib/shared/limits";
import { createBoundedQuiz } from "@/lib/server/bounded-quiz";
import type { QuizBudgetInput } from "@/lib/shared/quiz-budget";
import type { SectionEnrollment } from "@/lib/shared/section-quiz";
import {catalogAuthorDelivery} from "@/lib/server/nemotron-study-profile";

export const runtime = "nodejs";
// Serialize simultaneous starts locally without sharing a response or credential.
// Cross-process contention still has to win the immutable Drive assignment.
const starting=new Map<string,Promise<void>>();
async function withStart<T>(key:string|undefined,work:()=>Promise<T>){
  if(!key)return work();
  const prior=starting.get(key);
  let release!:()=>void;
  const ticket=new Promise<void>(resolve=>{release=resolve;});
  starting.set(key,ticket);
  try{
    await prior;
    return await work();
  }finally{
    release();
    if(starting.get(key)===ticket)starting.delete(key);
  }
}
export async function POST(request: Request) {
  return withSession(request, async (session) => {
    const input = await readJsonBody<Pick<GenerationOperation, "id" | "documentId" | "sourceMd5" | "kind"> &
      { sectionQuiz?: SectionEnrollment;
        intent?: GenerationIntent; resumeSaved?: boolean; continuing?: boolean; quizProfile?: GenerationOperation["quizProfile"];
        sourceFormat?: "layout-v2"; knowledgeId?: string; budgetSource?: QuizBudgetInput; budgetNonce?: string }>(request, 2_500_000);
    if (!input || (input.intent !== undefined && !["fresh", "resume"].includes(input.intent)))
      throw new AppError(400, "Yêu cầu tạo học liệu không hợp lệ.");
    const intent = input.intent ?? (input.continuing || input.resumeSaved ? "resume" : "fresh");
    if (intent === "fresh" && input.intent !== "fresh")
      throw new AppError(409, "Tải lại Margin trước khi bắt đầu lượt tạo học liệu mới.");
    if (intent === "resume") {
      const artifact = await publishedGeneration(session.accessToken, input);
      if (artifact) {
        if (artifact.sectionProof) {
          const { sectionOperation } = await import("@/lib/server/store");
          const { authorize } = await import("@/lib/server/section-quiz-store");
          await authorize(session,await sectionOperation(session.sub,session.accessToken,input));
        }
        return Response.json(await artifactRead(session,artifact),{headers:{"Cache-Control":"private, no-store"}});
      }
    }
    if(catalogAuthorDelivery())throw new AppError(409,"Mở Học tập trong Reader để tạo bằng worker Catalog.");
    // Requests from an older browser must finish with that browser's wire format.
    const fresh = intent === "fresh";
    if (fresh && input.kind === "quiz" && process.env.MARGIN_SECTION_WORKER === "1" &&
        (input.sourceFormat !== "layout-v2" || input.sectionQuiz?.version !== "section-v2"))
      throw new AppError(409, "Cần tải lại Margin và kiểm tra worker.");
    const freshPlan = input.kind === "quiz" ? NEMOTRON_QUIZ_COVERAGE_PLAN : NEMOTRON_COMPACT_PLAN;
    const supportsAdaptive = input.quizProfile === ADAPTIVE_QUIZ_PROFILE;
    const bounded = fresh && input.kind === "quiz" && process.env.MARGIN_BOUNDED_QUIZ === "1";
    if (fresh && input.quizProfile === BOUNDED_QUIZ_PROFILE && !bounded)
      throw new AppError(409, "Cấu hình tạo câu hỏi đã đổi. Tải lại Margin trước khi tạo.");
    if (bounded && (input.quizProfile !== BOUNDED_QUIZ_PROFILE || !input.budgetSource))
      throw new AppError(409, "Tải lại Margin để lập ngân sách trước khi tạo câu hỏi.");
    const profile = fresh ? academicProfile(input.kind) : undefined;
    if (profile && (input.sourceFormat !== "layout-v2" || !input.knowledgeId))
      throw new AppError(409, "Cần bản ghi nguồn theo chương để mở lượt học thuật. Kiểm tra lớp chữ và tải lại tài liệu.");
    const plan = bounded && input.budgetSource ? createBoundedQuiz({ ...input, id: input.budgetNonce || "" }, input.budgetSource, !!profile) : undefined;
    if (plan && plan.id !== input.id) throw new AppError(409, "Ngân sách câu hỏi không khớp mã phiên.");
    const quizProfile = plan ? BOUNDED_QUIZ_PROFILE : fresh && input.kind === "quiz" && supportsAdaptive &&
      process.env.MARGIN_ADAPTIVE_QUIZ === "1" ? ADAPTIVE_QUIZ_PROFILE : undefined;
    const summaryVerification = fresh && input.kind === "summary" && process.env.MARGIN_VERIFY_SUMMARY === "1";
    const sourceFormat = fresh && input.sourceFormat === "layout-v2" ? input.sourceFormat : undefined;
    const knowledge = fresh && sourceFormat && input.knowledgeId && (plan || summaryVerification) &&
      process.env.MARGIN_KNOWLEDGE === "1" ? await pinKnowledge(session, input, input.knowledgeId, ...(profile ? [true] as const : [])) : undefined;
    if (input.sectionQuiz && (!fresh || !knowledge || !plan || !profile || !input.budgetNonce))
      throw new AppError(409,"Không thể chuyển phiên bản giữa lượt.");
    const enrollOnce=async()=>{
      const s=input.sectionQuiz;
      if(!s || !plan)return;
      const {authorize,enrollFresh,hold}=await import("@/lib/server/section-quiz-store");
      const {existingSectionOperation}=await import("@/lib/server/store");
      const prior=await existingSectionOperation(session.sub,session.accessToken,input);
      if(!prior)return enrollFresh(session,{documentId:input.documentId,sourceMd5:input.sourceMd5,knowledge},input.budgetNonce!,plan.quizBudget,s,input.id);
      const head=await authorize(session,prior), c=head.sectionQuiz;
      if(c.version!==s.version || c.inventory!==s.inventory || c.revision!==s.revision || c.nonce!==input.budgetNonce ||
        c.clinicalAppraisal!==s.expectedAppraisal || !isDeepStrictEqual(c.shards,s.shards) ||
        !isDeepStrictEqual(head.knowledge,knowledge) || !isDeepStrictEqual(head.quizBudget,JSON.parse(JSON.stringify(plan.quizBudget))))throw hold();
      return c;
    };
    const key=input.sectionQuiz ? JSON.stringify([session.sub,input.documentId,input.id]) : undefined;
    return withStart(key,async()=>{
      request.signal.throwIfAborted();
      const sectionQuiz=await enrollOnce();
      const sectionReading = fresh && input.kind === "summary" && profile && knowledge &&
        process.env.MARGIN_SECTION_QUIZ === "1" && (await import("@/lib/server/academic-profile")).sectionEnabled()
        ? await (await import("@/lib/server/section-quiz-controller")).pinSectionReading(session,input.documentId,input.sourceMd5,knowledge)
        : undefined;
      const verificationOptions = { ...(sectionReading ? {sectionReading} : {}), ...(sectionQuiz ? { sectionQuiz } : {}), ...(profile ? { academicProfile: profile } : {}), ...(sourceFormat ? { sourceFormat } : {}), ...(knowledge ? { knowledge } : {}),
        ...(plan ? { quizBudget: plan.quizBudget } : {}),
        ...(fresh && input.kind === "quiz" && !profile && !sectionQuiz ? { quizEvidence: "option-quotes-v1" as const } : {}),
        ...(summaryVerification ? { summaryVerification: 1 as const } : {}) };
      const operation = await beginGeneration(session.sub, session.accessToken, input, !fresh,
        fresh ? "source-spans-v1" : undefined, fresh ? freshPlan : undefined, quizProfile,
        ...((plan || summaryVerification || sourceFormat || verificationOptions.quizEvidence) ? [verificationOptions] as const : []));
      if (operation.schema === 2) await (await import("@/lib/server/section-quiz-store")).authorize(session,operation);
      if (fresh && (JSON.stringify(operation.sectionQuiz) !== JSON.stringify(sectionQuiz) ||
          operation.executionPlan !== freshPlan || operation.quizProfile !== quizProfile ||
          operation.academicProfile?.version !== profile?.version || operation.academicProfile?.policy !== profile?.policy ||
           operation.academicProfile?.specialist !== profile?.specialist ||
          operation.sourceFormat !== sourceFormat || operation.knowledge?.id !== knowledge?.id))
        throw new AppError(409, "Lượt này đã được bắt đầu với cấu hình cũ. Chọn tiếp tục hoặc tạo lượt mới.");
      if (operation.quizProfile && input.quizProfile !== operation.quizProfile &&
          !(intent === "resume" && input.quizProfile === BOUNDED_QUIZ_PROFILE && operation.quizProfile === ADAPTIVE_QUIZ_PROFILE))
        throw new AppError(409, "Tải lại Margin để tiếp tục lượt tạo học liệu này.");
      // Retain dependent section heads until cleanup can prove absence of live readers.
      console.info("ai_generation_opened", { operationId: operation.id, kind: operation.kind, intent,
        executionPlan: operation.executionPlan, at: new Date().toISOString() });
      return Response.json({ operation, ...(operation.kind === "quiz" ? { dailyCallLimit: aiDailyCallLimit() } : {}) });
    });
  });
}

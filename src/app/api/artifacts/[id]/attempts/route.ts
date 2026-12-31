import { checkAttempt, confirmQuizRead, receipt, review } from "@/lib/server/quiz-view";
import { withSession } from "@/lib/server/session";
import { AppError } from "@/lib/server/errors";
import { getArtifact, lookupAttempt, listAttempts, saveAttempt } from "@/lib/server/store";
import { validIntent, canonicalSelection } from "@/lib/shared/quiz-attempt";
import { normalizedAnswers, scoreQuiz } from "@/lib/shared/quiz";
import type { QuizQuestion } from "@/lib/shared/types";
import { quizReadHeader } from "@/lib/shared/quiz-view";

export const runtime = "nodejs";
type Context = { params: Promise<{ id: string }> };

export async function GET(request: Request, context: Context) {
  return withSession(request, async (session) => {
    const { id } = await context.params;
    const artifact = await getArtifact(session.accessToken, id);
    if (artifact.kind !== "quiz") throw new AppError(400, "This resource is not a quiz.");
    const query = new URL(request.url).searchParams;
    if (query.size > 1 || query.size && !query.has("intent") && !query.has("attemptId")) throw new AppError(400,"Sai yêu cầu.");
    const expected = request.headers.get(quizReadHeader);
    const attemptId = query.get("attemptId");
    if (attemptId !== null) return Response.json(await review(session,artifact,attemptId,expected));
    const publication = await confirmQuizRead(session,artifact,expected);
    const readContext = publication?.readContext;
    const observed = publication ? {readContext,historyOnly:publication.historyOnly} : {};
    const intent = query.get("intent");
    if (intent !== null) {
      const attempt = await lookupAttempt(session.accessToken, session.sub, id, intent);
      if (readContext) await confirmQuizRead(session,artifact,readContext);
      if (!attempt) throw new AppError(404, "Chưa thấy biên nhận.","ATTEMPT_PENDING");
      if(publication)checkAttempt(session.sub,artifact,attempt);
      return Response.json({attempt:receipt(attempt),...observed});
    }
    const list = await listAttempts(session.accessToken,id);
    if (readContext) await confirmQuizRead(session,artifact,readContext);
    if(publication)for(const row of list)checkAttempt(session.sub,artifact,row);
    return Response.json({attempts:list.map(({id,createdAt,score,questionCount})=>({id,createdAt,score,questionCount})),...observed});
  });
}

export async function POST(request: Request, context: Context) {
  return withSession(request, async (session) => {
    const { id } = await context.params;
    const artifact = await getArtifact(session.accessToken, id);
    if (artifact.kind !== "quiz") throw new AppError(400, "This resource is not a quiz.");
    const body = await request.json().catch(() => null) as { answers?: unknown; intent?: unknown } | null;
    if (!validIntent(body?.intent)) throw new AppError(409, "Hãy tải lại Margin trước khi nộp.");
    const expected = request.headers.get(quizReadHeader);
    const verify = () => confirmQuizRead(session,artifact,expected,true);
    const publication=await verify();
    const questions = (artifact.payload as { questions: QuizQuestion[] }).questions;
    const answers = body?.answers;
    if (!Array.isArray(answers)) throw new AppError(400, "Answer every question first.");
    let score: number; let selected: number[][];
    try { selected = normalizedAnswers(questions, answers); score = scoreQuiz(questions, selected); }
    catch (error) { throw new AppError(400, error instanceof Error ? error.message : "Invalid answers."); }
    const attempt=await saveAttempt(session.accessToken, {
      schema: 2, artifactId: id, documentId: artifact.documentId, answers: canonicalSelection(selected), intent: body.intent, score,
      questionCount: questions.length,
    }, session.sub, artifact.sourceMd5,publication ? verify : undefined);
    if(publication) await verify();
    return Response.json({attempt:receipt(attempt),...(publication ? {readContext:publication.readContext,historyOnly:false} : {})});
  });
}

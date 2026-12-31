import { api, ApiError } from "./api";
import { confirmsAttempt } from "../shared/quiz-attempt";
import type { AttemptRecord } from "../shared/types";
import { quizReadHeader, quizReadChanged, quizReadChangedMessage, sameQuizRead, type QuizRead } from "../shared/quiz-view";

export async function submitOnce(bank: string, intent: string, answers: number[][], pending: boolean, readContext?:string, guard:()=>Promise<void>=async()=>{}) {
  const path = "/api/artifacts/" + encodeURIComponent(bank) + "/attempts";
  const headers: HeadersInit | undefined = readContext ? {[quizReadHeader]:readContext} : undefined;
  type Result = {attempt:AttemptRecord} & QuizRead;
  const lookup = () => api<Result>(path + "?intent=" + encodeURIComponent(intent), {headers});
  const check = async (result:Result) => {
    await guard();
    if (!sameQuizRead(result,readContext)) throw new ApiError(409,quizReadChangedMessage,quizReadChanged);
    const {attempt}=result;
    if (!confirmsAttempt(attempt, bank, intent, answers)) throw new ApiError(409,"Biên nhận khác bài làm.",quizReadChanged);
    return attempt;
  };
  // A delayed index or a lost ACK must never turn a lookup into another submission.
  await guard();
  if (pending) return check(await lookup());
  let result:Result;
  try {
    result=await api<Result>(path, { method: "POST", headers, body: JSON.stringify({ answers, intent }) });
  } catch (e) {
    if (e instanceof ApiError && e.status < 500) throw e;
    await guard();
    result=await lookup();
  }
  return check(result);
}

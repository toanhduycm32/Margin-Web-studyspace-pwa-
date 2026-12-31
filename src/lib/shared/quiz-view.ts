import type { ArtifactRecord, AttemptRecord, QuizQuestion } from "./types";
import type { QuestionGroup } from "./learning-navigation";

export type PracticeQuestion = {
  id:string; question:string; clinicalCase?:string; options:string[]; startPage:number; endPage:number;
  responseType:"single_best"|"select_all"|"select_n"; selectionCount?:number; shuffle:boolean;
};
export type Practice = Pick<ArtifactRecord,"id"|"createdAt"|"documentId"|"sourceMd5"|"generation"|
  "completion"|"resumable"|"readablePages"|"pageCount"|"coveredThroughPage"|"emptyPages"> & {
  kind:"quiz"; view:"practice-v1"; stamp:string; section:boolean; revision?:string;
  allocation?: { planned:number; published:number };
  groups:QuestionGroup[]; payload:{questions:PracticeQuestion[]};
};
export type ReaderArtifact = Practice | (ArtifactRecord & {kind:"summary"});
export type HistoryRow = Pick<AttemptRecord,"id"|"createdAt"|"score"|"questionCount">;
export type QuizRead = {readContext?:string; historyOnly?:boolean};
export type ArtifactRead = {artifact:ReaderArtifact} & QuizRead;
export type Review = {attempt: AttemptRecord; questions:QuizQuestion[]; stamp:string} & QuizRead;
export function sameQuizRead(value:QuizRead, context:string|undefined, historyOnly=false) {
  return value.readContext===context && (context ? value.historyOnly===historyOnly : value.historyOnly===undefined);
}

export const quizReadHeader = "X-Margin-Quiz-Read";
export const quizReadChanged = "QUIZ_READ_CHANGED";
export const quizReadChangedMessage = "Nguồn của bộ câu hỏi đã thay đổi. Hãy mở lại bộ này.";
export type SegmentRef = { ref:string; index:number; version:"segment-v1" };
export function answered(q:PracticeQuestion, ids:number[] = []) {
  return Array.isArray(ids) && ids.length > 0 && new Set(ids).size === ids.length &&
    ids.every(i=>Number.isInteger(i)&&i>=0&&i<q.options.length) &&
    (q.responseType==="select_all" || ids.length===(q.responseType==="select_n"?q.selectionCount:1));
}
export function practiceOrders(questions:PracticeQuestion[], prior?:number[][]) {
  return questions.map((q,i)=>{
    const row = q.options.map((_,j)=>j);
    if (!q.shuffle) return row;
    for(let j=row.length-1;j>0;j--){
      const k=crypto.getRandomValues(new Uint32Array(1))[0]%(j+1);
      [row[j],row[k]]=[row[k],row[j]];
    }
    if(row.length>1 && prior?.[i]?.every((v,k)=>v===row[k])) row.push(row.shift()!);
    return row;
  });
}

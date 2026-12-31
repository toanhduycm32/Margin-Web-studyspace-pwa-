import { practice,confirmQuizRead } from "@/lib/server/quiz-view";
import { quizReadHeader } from "@/lib/shared/quiz-view";
import { AppError } from "@/lib/server/errors";
import { sectionJournal } from "@/lib/server/section-quiz-controller";
import { withSession } from "@/lib/server/session";

export const runtime = "nodejs";

export async function GET(request: Request) {
  return withSession(request, async session => {
    const query = new URL(request.url).searchParams;
    for(const key of query.keys())if(query.getAll(key).length!==1)throw new AppError(400,"Tham số bị lặp.");
    const documentId = query.get("documentId") || "";
    const operationId = query.get("operationId") || "";
    const sourceMd5 = query.get("sourceMd5") || "";
    const cursor = query.get("after");
    if (!/^[a-zA-Z0-9_-]{1,160}$/.test(documentId) || !/^[a-f0-9-]{36}$/i.test(operationId) ||
        !/^[a-f0-9]{32}$/i.test(sourceMd5) || cursor !== null && !/^\d{1,5}$/.test(cursor)) {
      throw new AppError(400,"Tham số Nhật ký Quiz không hợp lệ.");
    }
    const bank=request.headers.get("X-Margin-Bank"), stamp=request.headers.get("X-Margin-View");
    const readContext=request.headers.get(quizReadHeader);
    const pinned=bank!==null || stamp!==null || readContext!==null;
    const mismatched=()=>new AppError(409,"Không khớp bản đã mở.");
    if(pinned && (!bank || !stamp || !readContext || !request.headers.get("X-Margin-Session")))throw mismatched();
    const confirm=async()=>{
      const saved=await (await import("@/lib/server/store")).getArtifact(session.accessToken,bank!);
      if(!await confirmQuizRead(session,saved,readContext,true))throw mismatched();
    };
    if(pinned)await confirm();
    const journal = await sectionJournal(session,{documentId,operationId,sourceMd5},cursor===null ? -1 : Number(cursor),
      pinned ? published=>{
        if(!published || published.bank.kind!=="quiz" || published.bank.id!==bank)throw mismatched();
        const view=practice(published.bank,session.sub,published.revision,published.allocation);
        if(!view.section || view.stamp!==stamp || view.documentId!==documentId ||
          view.sourceMd5!==sourceMd5 || view.generation?.operationId!==operationId)throw mismatched();
      } : undefined);
    if(pinned)await confirm();
    return Response.json({...journal,...(pinned?{readContext,historyOnly:false}:{})},{ headers:{"Cache-Control":"private, no-store"} });
  });
}

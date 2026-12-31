import { withSession } from "@/lib/server/session";
import { checkedPdf, getDocumentRecord, setProgress } from "@/lib/server/store";
import { AppError } from "@/lib/server/errors";
import { sectionEnabled } from "@/lib/server/academic-profile";
import { readClinicalEnrollment } from "@/lib/server/section-quiz-clinical";

export const runtime = "nodejs";
type Context = { params: Promise<{ id: string }> };

export async function GET(request: Request, context: Context) {
  return withSession(request, async (session) => {
    const { id } = await context.params;
    const [stored, file] = await Promise.all([
      getDocumentRecord(session.accessToken, id, session.sub), checkedPdf(session.accessToken, id),
    ]);
    if (!file.version) throw new AppError(412,"Không xác nhận được phiên bản PDF.");
    const quizEnrollment = sectionEnabled() && process.env.MARGIN_SECTION_WORKER==="1" && file.md5Checksum && file.version
      ? await readClinicalEnrollment({subject:session.sub,documentId:id,sourceMd5:file.md5Checksum,revision:file.version}).catch(()=>undefined)
      : undefined;
    const current = await checkedPdf(session.accessToken,id);
    if(current.version!==file.version || current.md5Checksum!==file.md5Checksum)
      throw new AppError(412,"PDF đã đổi. Hãy tải lại.");
    const previous=stored.record.progress?.revision;
    return Response.json({record:stored.record,file,changed:stored.record.importedMd5!==file.md5Checksum ||
      !!previous && previous!==file.version,
      ...(quizEnrollment ? {quizEnrollment} : {})});
  });
}

export async function PATCH(request: Request, context: Context) {
  return withSession(request, async (session) => {
    const { id } = await context.params;
    const body = await request.json().catch(() => null) as { page?: unknown; offset?: unknown; op?: unknown; version?: unknown; revision?: unknown; sourceMd5?: unknown } | null;
    if (typeof body?.page !== "number" || typeof body?.offset !== "number") throw new AppError(400, "Invalid reading position.");
    const progress = await setProgress(session.accessToken, id, body.page, body.offset, body, session.sub).catch(err=>{
      console.warn("Reading position update failed", err instanceof AppError ? err.status : 502,
        err instanceof AppError ? err.code ?? "drive" : "storage");
      throw err;
    });
    return Response.json({ saved: true, progress });
  });
}

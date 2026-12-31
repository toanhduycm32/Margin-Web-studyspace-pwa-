import { createHash } from "node:crypto";
import { withSession } from "@/lib/server/session";
import { checkedPdf, getDocumentRecord } from "@/lib/server/store";
import { driveFetch } from "@/lib/server/google";
import { AppError } from "@/lib/server/errors";
import { pdfRevisionTag, planPdfRange } from "@/lib/shared/range";

export const runtime = "nodejs";
export const maxDuration = 300;
type Context = { params: Promise<{ id: string }> };

type VerifiedPdf = { size: number; tag: string | undefined };
const verifiedFiles = new Map<string, { expiresAt: number; file: Promise<VerifiedPdf> }>();
const VERIFICATION_TTL_MS = 60_000;

function verifiedPdf(accessToken: string, owner: string, id: string, key: string): Promise<VerifiedPdf> {
  const cached = verifiedFiles.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.file;
  const file = Promise.all([getDocumentRecord(accessToken, id, owner), checkedPdf(accessToken, id)])
    .then(([, source]) => ({ size: Number(source.size), tag: pdfRevisionTag(source.version, source.md5Checksum) }))
    .catch((error) => { verifiedFiles.delete(key); throw error; });
  verifiedFiles.set(key, { expiresAt: Date.now() + VERIFICATION_TTL_MS, file });
  if (verifiedFiles.size > 64) verifiedFiles.delete(verifiedFiles.keys().next().value!);
  return file;
}

async function serve(request: Request, context: Context): Promise<Response> {
  return withSession(request, async (session) => {
    const { id } = await context.params;
    const expected = request.headers.get("If-Match");
    if (request.method !== "HEAD" && !expected)
      throw new AppError(428, "Hãy tải lại Margin để mở đúng phiên bản PDF.");
    const key = createHash("sha256").update(session.accessToken).update("\0").update(id).update("\0")
      .update(expected ?? "").digest("hex");
    const { size, tag } = await verifiedPdf(session.accessToken, session.sub, id, key);
    const changed = () => {
      verifiedFiles.delete(key);
      return new AppError(412, "PDF trên Drive đã thay đổi. Hãy mở lại tài liệu trước khi tiếp tục.");
    };
    if (expected && expected !== tag) throw changed();
    const headers = new Headers({ "Content-Type": "application/pdf", "Cache-Control": "private, no-store",
      "Accept-Ranges": "bytes", "Vary": "Cookie" });
    if (tag) headers.set("ETag", tag);
    if (request.method === "HEAD") {
      headers.set("Content-Length", String(size));
      return new Response(null, { status: 200, headers });
    }
    const plan = planPdfRange(request.headers.get("range"), size);
    if ("error" in plan) throw new AppError(plan.status, plan.error);
    const match = /^bytes=(\d+)-(\d+)$/.exec(plan.range)!;
    const begin = Number(match[1]);
    const end = Number(match[2]);
    const expectedRange = `bytes ${begin}-${end}/${size}`;
    const upstream = await driveFetch(session.accessToken,
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(id)}?alt=media`, {
        headers: { Range: plan.range }, signal: request.signal,
      });
    const completeFile = begin === 0 && end === size - 1;
    if (upstream.status !== 206 && !(upstream.status === 200 && completeFile)) {
      await upstream.body?.cancel();
      throw new AppError(502, "Google Drive ignored the requested PDF byte range.");
    }
    const maximum = 2 * 1024 * 1024 + 64 * 1024;
    const declared = Number(upstream.headers.get("content-length"));
    if (declared > maximum) {
      await upstream.body?.cancel();
      throw new AppError(502, "Drive did not provide a bounded PDF range.");
    }
    if (!upstream.body) throw new AppError(502, "Drive returned no PDF data.");
    const reader = upstream.body.getReader();
    const chunks: Buffer[] = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maximum) {
        await reader.cancel();
        throw new AppError(502, "Drive PDF range exceeded the response limit.");
      }
      chunks.push(Buffer.from(value));
    }
    if (total !== end - begin + 1) throw new AppError(502, "Google Drive returned an incomplete PDF byte range.");
    const bytes = Buffer.concat(chunks);
    if (begin === 0 && !bytes.subarray(0, 1024).toString("latin1").includes("%PDF-")) {
      throw new AppError(502, "Google Drive did not return PDF data.");
    }
    if (upstream.status === 206 && upstream.headers.get("content-range") !== expectedRange) {
      throw new AppError(502, "Google Drive returned a mismatched PDF byte range.");
    }
    // The cache only establishes an earlier observation of this exact version.
    // Re-read after the bytes have arrived, without a cache. A→B→A also changes
    // the monotonic Drive version, even if size and checksum return to A's.
    const after = await checkedPdf(session.accessToken, id);
    if (Number(after.size) !== size || pdfRevisionTag(after.version, after.md5Checksum) !== tag) throw changed();
    headers.set("Content-Range", expectedRange);
    headers.set("Content-Length", String(total));
    return new Response(bytes, { status: 206, headers });
  });
}

export async function GET(request: Request, context: Context) { return serve(request, context); }
export async function HEAD(request: Request, context: Context) { return serve(request, context); }

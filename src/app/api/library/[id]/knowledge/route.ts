import { withSession } from "@/lib/server/session";
import { readJsonBody } from "@/lib/server/body";
import { markdownKnowledge, type Selection } from "@/lib/server/chapter-knowledge";
import { indexKnowledge, relatedKnowledge } from "@/lib/server/knowledge-store";
import { AppError } from "@/lib/server/errors";

export const runtime = "nodejs";
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  return withSession(request, async session => {
    const { id } = await context.params;
    const input = await readJsonBody<{ sourceMd5: string; selection: Selection; export?: boolean }>(request, 2_500_000);
    if (!input || !/^[a-f0-9]{32}$/iu.test(input.sourceMd5)) throw new AppError(400, "Thiếu phiên bản PDF.");
    const { current, title } = await indexKnowledge(session, { documentId: id, sourceMd5: input.sourceMd5 }, input.selection);
    if (input.export !== true) return Response.json({ id: current.id, count: current.units.length });
    const peers = await relatedKnowledge(session, current);
    const note = markdownKnowledge(current, peers, title);
    if (Buffer.byteLength(note) > 3_500_000) throw new AppError(413, "Ghi chú quá lớn để xuất an toàn.");
    return new Response(note, { headers: {
      "Content-Type": "text/markdown; charset=utf-8", "X-Content-Type-Options": "nosniff",
      "Content-Disposition": `attachment; filename="Margin-${current.id.slice(0, 16)}.md"`,
    } });
  });
}

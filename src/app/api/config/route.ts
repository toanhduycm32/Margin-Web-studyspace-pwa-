import { setupMissing } from "@/lib/server/config";
import { aiAccountConcurrency } from "@/lib/server/ai-admission";

export async function GET() {
  return Response.json({ missing: setupMissing(), aiWorkers: aiAccountConcurrency(),
    boundedQuiz: process.env.MARGIN_BOUNDED_QUIZ === "1" }, { headers: { "Cache-Control": "no-store" } });
}

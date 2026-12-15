import { academicProfile } from "@/lib/server/academic-profile";
import { setupMissing } from "@/lib/server/config";
import { aiAccountConcurrency } from "@/lib/server/ai-admission";

export async function GET() {
  return Response.json({ missing: setupMissing(), aiWorkers: aiAccountConcurrency(),
    academicQuiz: !!academicProfile("quiz"), academicSummary: !!academicProfile("summary"),
    knowledge: process.env.MARGIN_KNOWLEDGE === "1", verifiedSummary: process.env.MARGIN_VERIFY_SUMMARY === "1",
    boundedQuiz: process.env.MARGIN_BOUNDED_QUIZ === "1" }, { headers: { "Cache-Control": "no-store" } });
}

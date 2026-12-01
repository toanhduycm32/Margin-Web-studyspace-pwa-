import { setupMissing } from "@/lib/server/config";
import { aiAccountConcurrency } from "@/lib/server/ai-admission";

export async function GET() {
  return Response.json({ missing: setupMissing(), aiWorkers: aiAccountConcurrency() }, { headers: { "Cache-Control": "no-store" } });
}

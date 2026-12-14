import { startOAuth } from "@/lib/server/oauth";
import { checkOrigin } from "@/lib/server/session";
import { failure } from "@/lib/server/errors";
import { authorizedEmails } from "@/lib/server/config";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    checkOrigin(request);
    authorizedEmails();
    return startOAuth();
  } catch (error) { return failure(error); }
}

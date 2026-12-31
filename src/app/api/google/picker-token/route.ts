import { pickerConfig } from "@/lib/server/config";
import { startOAuth } from "@/lib/server/oauth";
import { clearPickerCookie, readPickerGrant, withSession } from "@/lib/server/session";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const response = await withSession(request, async (session) => {
    const { picker } = pickerConfig();
    if (!picker) return Response.json({ error: "Trình chọn Google Drive chưa được cấu hình đầy đủ." }, { status: 503 });
    if (new URL(request.url).searchParams.get("resume") !== "1") return startOAuth(session);
    const accessToken = readPickerGrant(request, session);
    return Response.json({ accessToken, picker }, { headers: { "Set-Cookie": clearPickerCookie() } });
  });
  response.headers.set("Cache-Control", "no-store");
  return response;
}

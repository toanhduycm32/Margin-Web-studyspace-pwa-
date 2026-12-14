export class ApiError extends Error {
  constructor(public status: number, message: string, public code?: string,
    public retryAfterMs?: number) { super(message); }
}

// Page lifetime only. Never persist this marker or send it outside same-origin app routes.
let tabSession: string | undefined;
export const tabHeaders = (): Record<string, string> => tabSession ? { "X-Margin-Session": tabSession } : {};

export async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers);
  if (tabSession && path.startsWith("/api/")) headers.set("X-Margin-Session", tabSession);
  if (options.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  const response = await fetch(path, { ...options, headers, credentials: "same-origin", cache: "no-store" });
  const data = await response.json().catch(() => ({})) as T & { error?: string; code?: string; retryAfterMs?: number };
  if (!response.ok) throw new ApiError(response.status, vietnameseMessage(data.error || "Request failed.", response.status),
    data.code, Number.isFinite(data.retryAfterMs) ? data.retryAfterMs : undefined);
  if (path === "/api/auth/me") {
    const marker = response.headers.get("X-Margin-Session");
    if (!marker || tabSession && tabSession !== marker)
      throw new ApiError(409, "Phiên Google đã thay đổi. Hãy tải lại trang.", "SESSION_CHANGED");
    tabSession = marker;
  }
  if (path === "/api/auth/disconnect") tabSession = undefined;
  return data;
}
import { vietnameseMessage } from "@/lib/shared/messages";

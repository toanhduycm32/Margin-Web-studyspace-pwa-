import { AppError } from "./errors";

export function appOrigin(): string {
  const raw = process.env.APP_ORIGIN;
  if (!raw) throw new AppError(503, "APP_ORIGIN is not configured.");
  let url: URL;
  try { url = new URL(raw); } catch { throw new AppError(503, "APP_ORIGIN is invalid."); }
  if (url.origin !== raw.replace(/\/$/, "") ||
      (url.protocol !== "https:" && !(url.protocol === "http:" && url.hostname === "localhost"))) {
    throw new AppError(503, "APP_ORIGIN must be an HTTPS origin or http://localhost:3000.");
  }
  return url.origin;
}

export function authorizedEmails(): Set<string> {
  // OWNER_EMAIL keeps an existing single-user installation working until it is migrated.
  const raw = process.env.AUTHORIZED_GOOGLE_EMAILS ?? process.env.OWNER_EMAIL ?? "";
  const emails = raw.split(/[\n,]/).map((value) => value.trim().toLowerCase()).filter(Boolean);
  if (!emails.length || emails.length > 100 || emails.some((email) =>
    !/^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/.test(email))) {
    throw new AppError(503, "AUTHORIZED_GOOGLE_EMAILS must list 1–100 valid email addresses.");
  }
  return new Set(emails);
}

export function isAuthorizedEmail(email: string): boolean {
  return authorizedEmails().has(email.trim().toLowerCase());
}

export function googleCredentials() {
  const clientId = process.env.GOOGLE_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
  if (!clientId || !clientSecret) throw new AppError(503, "Google OAuth is not configured.");
  return { clientId, clientSecret, redirectUri: `${appOrigin()}/api/auth/callback` };
}

// These public values can change after the client was built. Read them by name on each request.
const runtimeValue = (name: string) => process.env[name];

export function pickerConfig() {
  const keyName = "NEXT_PUBLIC_GOOGLE_PICKER_API_KEY", idName = "NEXT_PUBLIC_GOOGLE_APP_ID";
  const apiKey = runtimeValue(keyName), appId = runtimeValue(idName);
  const privateValues = ["GOOGLE_CLIENT_SECRET", "SESSION_SECRET", "NVIDIA_API_KEY", "MARGIN_WORKER_SECRET"].map(runtimeValue);
  const missing: string[] = [];
  if (!apiKey || /[\s\p{Cc}]/u.test(apiKey) || privateValues.includes(apiKey)) missing.push(keyName);
  if (!appId || !/^[0-9]+$/.test(appId) || !/[1-9]/.test(appId) || privateValues.includes(appId)) missing.push(idName);
  return { missing, picker: !missing.length && apiKey && appId ? { apiKey, appId } : null };
}

export function setupMissing(): string[] {
  const required = ["APP_ORIGIN", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET",
    "SESSION_SECRET", "NVIDIA_API_KEY"];
  const missing = required.filter((name) => !process.env[name]);
  missing.push(...pickerConfig().missing);
  try { authorizedEmails(); } catch { missing.push("AUTHORIZED_GOOGLE_EMAILS"); }
  return missing;
}

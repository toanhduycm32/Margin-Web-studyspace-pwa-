import { createHash, randomBytes } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import type { DriveFile } from "@/lib/shared/types";
import { googleCredentials } from "./config";
import { AppError } from "./errors";
import { readBodyBytes } from "./body";
import { MAX_LEARNING_RECORD_BYTES } from "@/lib/shared/limits";

export const DRIVE_FILE_SCOPE = "https://www.googleapis.com/auth/drive.file";
export const APP_DATA_SCOPE = "https://www.googleapis.com/auth/drive.appdata";
export const GOOGLE_SCOPES = `openid email ${DRIVE_FILE_SCOPE} ${APP_DATA_SCOPE}`;
export const PICKER_SCOPES = `openid ${DRIVE_FILE_SCOPE}`;

type TokenResult = { access_token?: string; refresh_token?: string; expires_in?: number; scope?: string; error?: string };
export type GoogleTokens = { accessToken: string; refreshToken: string; expiresAt: number };
export type GoogleIdentity = { sub: string; email: string; email_verified: boolean };

type TokenContext = { tokens: GoogleTokens; knownTokens: Set<string>; refreshing?: Promise<void> };
const tokenContext = new AsyncLocalStorage<TokenContext>();

// A long inference can outlive the access token admitted at request start.
// The context belongs to one authenticated request, never a process-wide user.
export function withGoogleTokenRefresh<T>(tokens: GoogleTokens, operation: () => Promise<T>): Promise<T> {
  return tokenContext.run({ tokens, knownTokens: new Set([tokens.accessToken]) }, operation);
}

async function currentDriveToken(supplied: string): Promise<string> {
  const current = tokenContext.getStore();
  if (!current || !current.knownTokens.has(supplied)) return supplied;
  if (current.tokens.expiresAt <= Date.now() + 60_000) {
    current.refreshing ||= refreshAccessToken(current.tokens.refreshToken).then((refreshed) => {
      Object.assign(current.tokens, refreshed);
      current.knownTokens.add(refreshed.accessToken);
    }).finally(() => { current.refreshing = undefined; });
    await current.refreshing;
  }
  return current.tokens.accessToken;
}

export function authorizationUrl(state: string, challenge: string, pickerSubject?: string): string {
  const { clientId, redirectUri } = googleCredentials();
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  for (const [key, value] of Object.entries({ client_id: clientId, redirect_uri: redirectUri,
    response_type: "code", state, code_challenge_method: "S256", code_challenge: challenge,
    ...(pickerSubject ? { scope: PICKER_SCOPES, access_type: "online", login_hint: pickerSubject,
      include_granted_scopes: "false" } : { scope: GOOGLE_SCOPES, access_type: "offline", prompt: "consent" }) })) {
    url.searchParams.set(key, value);
  }
  return url.toString();
}

async function tokenRequest(params: Record<string, string>): Promise<TokenResult> {
  const { clientId, clientSecret } = googleCredentials();
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, ...params }),
    cache: "no-store",
  });
  const data = await response.json() as TokenResult;
  if (!response.ok || !data.access_token) {
    if (data.error === "invalid_grant") throw new AppError(401, "Google permission expired. Connect again.");
    throw new AppError(502, "Google authorization failed. Try connecting again.");
  }
  return data;
}

function authorizationCode(code: string, verifier: string) {
  return tokenRequest({ code, code_verifier: verifier,
    redirect_uri: googleCredentials().redirectUri, grant_type: "authorization_code" });
}

export async function exchangeCode(code: string, verifier: string): Promise<GoogleTokens> {
  const token = await authorizationCode(code, verifier);
  const scopes = (token.scope || "").split(" ");
  if (!token.refresh_token || !scopes.includes(DRIVE_FILE_SCOPE) || !scopes.includes(APP_DATA_SCOPE)) {
    throw new AppError(403, "Google did not grant reusable Drive access. Connect again and approve both Drive permissions.");
  }
  return { accessToken: token.access_token!, refreshToken: token.refresh_token,
    expiresAt: Date.now() + Math.max(60, (token.expires_in || 3600) - 60) * 1000 };
}

export async function refreshAccessToken(refreshToken: string): Promise<GoogleTokens> {
  const token = await tokenRequest({ refresh_token: refreshToken, grant_type: "refresh_token" });
  return { accessToken: token.access_token!, refreshToken: token.refresh_token || refreshToken,
    expiresAt: Date.now() + Math.max(60, (token.expires_in || 3600) - 60) * 1000 };
}

async function userInfo(accessToken: string): Promise<Partial<GoogleIdentity>> {
  const response = await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
    headers: { Authorization: `Bearer ${accessToken}` }, cache: "no-store",
  });
  if (!response.ok) throw new AppError(502, "Could not verify Google account.");
  return response.json();
}

export async function exchangePickerCode(code: string, verifier: string, subject: string): Promise<string> {
  const token = await authorizationCode(code, verifier);
  const scopes = new Set((token.scope || "").trim().split(/\s+/));
  if (scopes.size !== 2 || !scopes.has("openid") || !scopes.has(DRIVE_FILE_SCOPE) ||
      token.refresh_token || !token.expires_in || token.expires_in < 120)
    throw new AppError(403, "Google chưa cấp đúng quyền riêng cho trình chọn PDF.");
  // A login hint is not proof of the account that authorized the narrow grant.
  if ((await userInfo(token.access_token!)).sub !== subject)
    throw new AppError(403, "Hãy chọn tài khoản Google đang đăng nhập trong Margin.");
  return token.access_token!;
}

export async function googleIdentity(accessToken: string): Promise<GoogleIdentity> {
  const identity = await userInfo(accessToken);
  if (!identity.sub || !identity.email || identity.email_verified !== true) {
    throw new AppError(403, "A verified Google email is required.");
  }
  return { sub: identity.sub, email: identity.email, email_verified: true };
}

export async function revokeGoogle(refreshToken: string): Promise<void> {
  const response = await fetch("https://oauth2.googleapis.com/revoke", {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ token: refreshToken }), cache: "no-store",
  });
  if (!response.ok && response.status !== 400) throw new AppError(502, "Google did not confirm disconnection. Try again.");
}

export async function driveFetch(accessToken: string, url: string | URL, options: RequestInit = {}): Promise<Response> {
  const headers = new Headers(options.headers);
  headers.set("Authorization", `Bearer ${await currentDriveToken(accessToken)}`);
  const response = await fetch(url, { ...options, headers, cache: "no-store" });
  if (response.status === 401) throw new AppError(401, "Google permission expired. Connect again.");
  if (response.status === 429) throw new AppError(429, "Google Drive đang giới hạn số yêu cầu. Hãy thử lại sau.", "DRIVE_RATE_LIMIT");
  if (response.status === 403) {
    const body = await response.json().catch(() => null) as { error?: { errors?: { reason?: string }[] } } | null;
    const reasons = Array.isArray(body?.error?.errors) ? body.error.errors.map((error) => error?.reason) : [];
    if (reasons.includes("dailyLimitExceeded")) {
      throw new AppError(503, "Ứng dụng đã hết hạn mức Google Drive trong ngày.", "DRIVE_DAILY_LIMIT");
    }
    if (reasons.includes("rateLimitExceeded") || reasons.includes("userRateLimitExceeded")) {
      throw new AppError(429, "Google Drive đang giới hạn số yêu cầu. Hãy thử lại sau.", "DRIVE_RATE_LIMIT");
    }
    throw new AppError(403, "Google Drive access was denied for this file.");
  }
  if (response.status === 404) throw new AppError(404, "Google Drive file was not found.");
  if (response.status === 412) throw new AppError(412, "Dữ liệu đã thay đổi. Hãy tải lại.", "PRECONDITION");
  if (response.status === 409) throw new AppError(409, "Google Drive đã nhận mã tệp này.", "DRIVE_ID_CONFLICT");
  if (!response.ok) throw new AppError(502, `Google Drive request failed (${response.status}).`);
  return response;
}

export async function driveFile(accessToken: string, id: string): Promise<DriveFile> {
  if (!/^[A-Za-z0-9_-]{8,160}$/.test(id)) throw new AppError(400, "Invalid Drive file ID.");
  const url = new URL(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(id)}`);
  url.searchParams.set("fields", "id,name,mimeType,trashed,size,md5Checksum,version,modifiedTime,capabilities(canDownload)");
  return driveFetch(accessToken, url).then((response) => response.json() as Promise<DriveFile>);
}

export type AppDataMeta = {
  id: string; name: string; description?: string; modifiedTime?: string; createdTime?: string;
  appProperties?: Record<string, string>;
};

export async function generateAppDataIds(accessToken: string, count: number): Promise<string[]> {
  const url = new URL("https://www.googleapis.com/drive/v3/files/generateIds");
  url.searchParams.set("space", "appDataFolder");
  url.searchParams.set("count", String(count));
  const { ids } = await (await driveFetch(accessToken, url)).json() as { ids?: string[] };
  if (!Array.isArray(ids) || ids.length !== count || new Set(ids).size !== count ||
      ids.some((id) => typeof id !== "string" || !/^[A-Za-z0-9_-]{8,100}$/.test(id)))
    throw new AppError(502, "Drive chưa cấp đủ mã tệp hợp lệ. Hãy thử lại.");
  return ids;
}

export async function appDataMetadata(accessToken: string, id: string): Promise<AppDataMeta | null> {
  if (!/^[A-Za-z0-9_-]{8,160}$/.test(id)) throw new AppError(400, "Invalid data record ID.");
  const url = new URL(`https://www.googleapis.com/drive/v3/files/${id}`);
  url.searchParams.set("fields", "id,name,createdTime,appProperties,spaces,trashed");
  try {
    const meta = await (await driveFetch(accessToken, url)).json() as AppDataMeta & { spaces?: string[]; trashed?: boolean };
    if (meta.id !== id || meta.trashed || !meta.spaces?.includes("appDataFolder") || meta.appProperties?.app !== "margin-v1")
      throw new AppError(409, "Mã tệp không thuộc vùng dữ liệu riêng của Margin.");
    return meta;
  } catch (error) {
    if (error instanceof AppError && error.status === 404) return null;
    throw error;
  }
}

function quote(value: string): string { return `'${value.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`; }

export async function listAppData(accessToken: string, filters: { kind?: string; name?: string; documentId?: string; artifactId?: string; operationId?: string; quotaDay?: string; pageToken?: string; pageSize?: number; orderBy?: string } = {}) {
  const url = new URL("https://www.googleapis.com/drive/v3/files");
  url.searchParams.set("spaces", "appDataFolder");
  const clauses = ["trashed = false", "appProperties has { key='app' and value='margin-v1' }"];
  if (filters.kind) clauses.push(`appProperties has { key='kind' and value=${quote(filters.kind)} }`);
  if (filters.documentId) clauses.push(`appProperties has { key='documentId' and value=${quote(filters.documentId)} }`);
  if (filters.artifactId) clauses.push(`appProperties has { key='artifactId' and value=${quote(filters.artifactId)} }`);
  if (filters.operationId) clauses.push(`appProperties has { key='operationId' and value=${quote(filters.operationId)} }`);
  if (filters.quotaDay) clauses.push(`appProperties has { key='quotaDay' and value=${quote(filters.quotaDay)} }`);
  if (filters.name) clauses.push(`name = ${quote(filters.name)}`);
  url.searchParams.set("q", clauses.join(" and "));
  url.searchParams.set("fields", "nextPageToken,incompleteSearch,files(id,name,description,createdTime,modifiedTime,appProperties)");
  url.searchParams.set("pageSize", String(Math.min(1000, Math.max(1, filters.pageSize || 100))));
  if (filters.orderBy) url.searchParams.set("orderBy", filters.orderBy);
  if (filters.pageToken) url.searchParams.set("pageToken", filters.pageToken);
  const response = await driveFetch(accessToken, url);
  const page = await response.json() as { nextPageToken?: string; incompleteSearch?: boolean; files?: AppDataMeta[] };
  if (page.incompleteSearch) throw new AppError(503, "Drive chưa trả đủ kết quả. Vui lòng thử lại.");
  return page;
}

export async function findAppData(accessToken: string, name: string, options: { unique?: boolean } = {}): Promise<AppDataMeta | null> {
  let pageToken: string | undefined;
  let match: AppDataMeta | null = null;
  for (let page = 0; page < 8; page++) {
    const result = await listAppData(accessToken, { name, pageSize: 2, orderBy: "createdTime asc", pageToken });
    if (result.files?.length) {
      if (!options.unique) return result.files[0];
      match ??= result.files[0];
      if (result.files.some((candidate) => candidate.id !== match!.id))
        throw new AppError(409, "Drive có nhiều bản ghi cho cùng một lượt. Hãy mở lại tài liệu và tạo lượt mới.", "AMBIGUOUS_RECORD");
    }
    if (!result.nextPageToken) return match;
    pageToken = result.nextPageToken;
  }
  throw new AppError(503, "Drive chưa xác nhận bản ghi. Vui lòng thử lại.");
}

export async function readAppData<T>(accessToken: string, id: string, headers?: { etag?: string }): Promise<T> {
  if (!/^[A-Za-z0-9_-]{8,160}$/.test(id)) throw new AppError(400, "Invalid data record ID.");
  const response = await driveFetch(accessToken, `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(id)}?alt=media`);
  try {
    const bytes = await readBodyBytes(response, MAX_LEARNING_RECORD_BYTES);
    if (headers) {
      headers.etag = response.headers.get("etag") || undefined;
      // Media downloads may omit validators. Bind the metadata validator to
      // the very same bytes before allowing a conditional position update.
      if (!headers.etag || headers.etag.startsWith("W/")) {
        const meta = await driveFetch(accessToken, "https://www.googleapis.com/drive/v3/files/" +
          encodeURIComponent(id) + "?fields=id,md5Checksum,trashed");
        const current = await meta.json() as {id?:string;md5Checksum?:string;trashed?:boolean};
        if (current.id !== id || current.trashed || current.md5Checksum !== createHash("md5").update(bytes).digest("hex"))
          throw new AppError(409, "Vị trí đã đổi. Hãy tải lại trang.", "POSITION_CHANGED");
        headers.etag = meta.headers.get("etag") || undefined;
      }
    }
    return JSON.parse(new TextDecoder().decode(bytes)) as T;
  }
  catch (error) {
    if (error instanceof AppError && error.status === 413) throw new AppError(413, "Stored learning record is too large.");
    if (error instanceof AppError) throw error;
    throw new AppError(502, "Stored learning record is damaged or could not be fully downloaded. Retry shortly.");
  }
}

export async function createAppData(accessToken: string, name: string, value: unknown,
  properties: Record<string, string>, description = "", id?: string): Promise<AppDataMeta> {
  if (id !== undefined && !/^[A-Za-z0-9_-]{8,160}$/.test(id)) throw new AppError(400, "Invalid data record ID.");
  const metadata = { ...(id ? { id } : {}), name, mimeType: "application/json", parents: ["appDataFolder"],
    description: description.slice(0, 200), appProperties: { app: "margin-v1", ...properties } };
  const boundary = `margin_${randomBytes(12).toString("hex")}`;
  const json = JSON.stringify(value);
  if (Buffer.byteLength(json) > MAX_LEARNING_RECORD_BYTES) throw new AppError(413, "Learning record is too large.");
  const body = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n` +
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${json}\r\n--${boundary}--`;
  const url = new URL("https://www.googleapis.com/upload/drive/v3/files");
  url.searchParams.set("uploadType", "multipart");
  url.searchParams.set("fields", "id,name,description,createdTime,modifiedTime,appProperties");
  const response = await driveFetch(accessToken, url, { method: "POST", headers: { "Content-Type": `multipart/related; boundary=${boundary}` },
    body });
  return response.json() as Promise<AppDataMeta>;
}

export async function deleteAppData(accessToken: string, meta: AppDataMeta): Promise<void> {
  if (!/^[A-Za-z0-9_-]{8,160}$/.test(meta.id) || meta.appProperties?.app !== "margin-v1" ||
      meta.appProperties.publicationRoot || !["artifact", "attempt"].includes(meta.appProperties?.kind || "")) {
    throw new AppError(400, "Không thể xóa bản ghi ngoài phạm vi học liệu.");
  }
  try { await driveFetch(accessToken, `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(meta.id)}`, { method: "DELETE" }); }
  catch (error) { if (!(error instanceof AppError) || error.status !== 404) throw error; }
}

export async function deleteTemporaryAppData(accessToken: string, meta: AppDataMeta,
  scope: { operationId: string; documentId: string; sourceMd5: string }): Promise<void> {
  const props = meta.appProperties;
  if (!/^[A-Za-z0-9_-]{8,160}$/.test(meta.id) || props?.app !== "margin-v1" ||
      !["map", "semantic-understanding", "generation-checkpoint", "generation"].includes(props.kind || "") ||
      props.operationId !== scope.operationId || props.documentId !== scope.documentId ||
      props.sourceMd5 !== scope.sourceMd5) throw new AppError(400, "Bản ghi tạm không khớp phiên tạo học liệu.");
  try { await driveFetch(accessToken, `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(meta.id)}`, { method: "DELETE" }); }
  catch (error) { if (!(error instanceof AppError) || error.status !== 404) throw error; }
}

export async function markAiUsageUnsent(accessToken: string, meta: AppDataMeta, day: string): Promise<void> {
  const props = meta.appProperties;
  if (!/^[A-Za-z0-9_-]{8,160}$/.test(meta.id) || props?.app !== "margin-v1" ||
      props.kind !== "ai-usage" || props.quotaDay !== day) throw new AppError(502, "Bản giữ hạn mức AI không khớp.");
  await driveFetch(accessToken, `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(meta.id)}`, {
    method: "PATCH", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ appProperties: { ...props, kind: "ai-usage-unsent" } }),
  });
}

export async function updateAppData(accessToken: string, id: string, value: unknown, etag?: string): Promise<void> {
  if (!/^[A-Za-z0-9_-]{8,160}$/.test(id)) throw new AppError(400, "Invalid data record ID.");
  const body = JSON.stringify(value);
  if (Buffer.byteLength(body) > MAX_LEARNING_RECORD_BYTES) throw new AppError(413, "Learning record is too large.");
  await driveFetch(accessToken, `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(id)}?uploadType=media`, {
    method: "PATCH", headers: { "Content-Type": "application/json", ...(etag ? { "If-Match": etag } : {}) }, body,
  });
}

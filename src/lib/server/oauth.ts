import { createHash, randomBytes } from "node:crypto";
import { seal, sign, unseal, verify } from "./crypto";
import { authorizationUrl } from "./google";
import { oauthNonceCookie, readNonce, type Session } from "./session";

type Transaction = { nonce: string; verifier: string; picker?: { sub: string; connectedAt: string } };
type State = { nonce: string; expiresAt: number };

export function startOAuth(pickerSession?: Session) {
  const transaction: Transaction = {
    nonce: randomBytes(24).toString("base64url"),
    verifier: randomBytes(32).toString("base64url"),
    ...(pickerSession ? { picker: { sub: pickerSession.sub, connectedAt: pickerSession.connectedAt } } : {}),
  };
  const state = sign({ nonce: transaction.nonce, expiresAt: Date.now() + 600_000 } satisfies State);
  const challenge = createHash("sha256").update(transaction.verifier).digest("base64url");
  const response = Response.json({ url: authorizationUrl(state, challenge, transaction.picker?.sub) },
    { headers: { "Cache-Control": "no-store" } });
  response.headers.append("Set-Cookie", oauthNonceCookie(seal(transaction)));
  return response;
}

export function oauthTransaction(request: Request) {
  const params = new URL(request.url).searchParams;
  const cookie = readNonce(request);
  const state = verify<State>(params.get("state") || "");
  if (!cookie || !state || !Number.isSafeInteger(state.expiresAt) || state.expiresAt <= Date.now() ||
      (params.has("iss") && params.get("iss") !== "https://accounts.google.com")) throw new Error("Invalid OAuth state.");
  const transaction = unseal<Transaction>(cookie);
  if (!transaction.nonce || transaction.nonce !== state.nonce || !/^[A-Za-z0-9_-]{43}$/.test(transaction.verifier))
    throw new Error("Invalid OAuth transaction.");
  return transaction;
}

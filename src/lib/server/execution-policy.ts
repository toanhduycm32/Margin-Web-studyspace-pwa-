import { AppError } from "./errors";

export type AiExecutionPolicy = {
  localLongRunning: boolean;
  providerTimeoutMs?: number;
  routeTimeoutMs?: number;
  stream: boolean;
  idleTimeoutMs: number;
};

export function aiExecutionPolicy(): AiExecutionPolicy {
  // next start also uses NODE_ENV=production locally. VERCEL is the hosting
  // boundary; a copied local flag must never relax a deployed function limit.
  let loopback = false;
  try { loopback = ["localhost", "127.0.0.1", "[::1]"].includes(new URL(process.env.APP_ORIGIN || "").hostname); }
  catch { /* Missing/invalid app configuration cannot enable the local override. */ }
  const localLongRunning = process.env.MARGIN_LOCAL_LONG_RUNNING === "1" && !process.env.VERCEL && loopback;
  const configuredIdle = Number(process.env.MARGIN_LOCAL_AI_IDLE_MS);
  const localIdle = Number.isSafeInteger(configuredIdle) && configuredIdle >= 300_000 && configuredIdle <= 3_600_000
    ? configuredIdle : 900_000;
  return { localLongRunning, providerTimeoutMs: localLongRunning ? undefined : 260_000,
    routeTimeoutMs: localLongRunning ? undefined : 280_000, stream: localLongRunning,
    // A local streamed request has no wall deadline. Only prolonged silence
    // ends it; reasoning/content events reset this inactivity clock.
    idleTimeoutMs: localLongRunning ? localIdle : 300_000 };
}

export function aiRouteSignal(requestSignal: AbortSignal): AbortSignal {
  const timeout = aiExecutionPolicy().routeTimeoutMs;
  return timeout === undefined ? requestSignal : AbortSignal.any([requestSignal, AbortSignal.timeout(timeout)]);
}

export function providerIdleError(): AppError {
  return new AppError(504, "NVIDIA stopped sending progress for too long. Retry to reuse completed work.");
}

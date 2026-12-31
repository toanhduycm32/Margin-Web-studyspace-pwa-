export type AiExecutionPolicy = {
  localLongRunning: boolean;
  stream: boolean;
};

export function aiExecutionPolicy(): AiExecutionPolicy {
  // Keep the existing wire mode and local-only capability. The platform owns
  // any function lifetime limit; the application does not arm a timer.
  let loopback = false;
  try { loopback = ["localhost", "127.0.0.1", "[::1]"].includes(new URL(process.env.APP_ORIGIN || "").hostname); }
  catch { /* Missing/invalid app configuration cannot enable the local override. */ }
  const localLongRunning = process.env.MARGIN_LOCAL_LONG_RUNNING === "1" && !process.env.VERCEL && loopback;
  return { localLongRunning, stream: localLongRunning };
}

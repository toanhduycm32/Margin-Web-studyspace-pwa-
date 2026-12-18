import { Agent } from "undici";
import type { AiExecutionPolicy } from "./execution-policy";

// Native fetch can stop while waiting for headers before Margin's local idle
// clock expires. Leave connection establishment alone. For loopback development
// only, let the same abort signal govern silence before and after the first byte.
let localAgent: Agent | undefined;
export function streamTransport(policy: AiExecutionPolicy): { dispatcher?: ReturnType<Agent["compose"]> } {
  if (!policy.localLongRunning || !policy.stream) return {};
  const timeout = policy.idleTimeoutMs + 5_000;
  const agent = localAgent ??= new Agent();
  return { dispatcher: agent.compose(next => (opts, handler) =>
    next({ ...opts, headersTimeout: timeout, bodyTimeout: timeout }, handler)) };
}

export function networkFailureCode(error: unknown) {
  const cause = error instanceof Error ? error.cause : undefined;
  const code = cause && typeof cause === "object" && "code" in cause ? cause.code : undefined;
  return typeof code === "string" && /^(?:UND_ERR_(?:HEADERS_TIMEOUT|BODY_TIMEOUT|CONNECT_TIMEOUT|SOCKET)|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN)$/.test(code)
    ? code : undefined;
}

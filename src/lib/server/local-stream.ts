import { Agent } from "undici";
let studyAgent: ReturnType<Agent["compose"]> | undefined;
function quietAgent() {
  const agent = new Agent({ connections: 1 });
  const dispatcher = agent.compose(next => (options, handler) =>
    next({ ...options, headersTimeout: 0, bodyTimeout: 0 }, handler));
  return { dispatcher, close: () => agent.destroy() };
}
// Only the new request owns this dispatcher. Its verified destruction cannot
// cancel another operation and does not establish an upstream result.
export const isolatedInferenceTransport = quietAgent;
// Quiet reasoning is not a transport failure. Keep cancellation through the
// caller's signal and retain the socket's real connection and failure events.
export function inferenceTransport() {
  return {dispatcher: studyAgent ??= new Agent().compose(next=>(options,handler)=>
    next({...options,headersTimeout:0,bodyTimeout:0},handler))};
}

export function networkFailureCode(error: unknown) {
  const cause = error instanceof Error ? error.cause : undefined;
  const code = cause && typeof cause === "object" && "code" in cause ? cause.code : undefined;
  return typeof code === "string" && /^(?:UND_ERR_(?:HEADERS_TIMEOUT|BODY_TIMEOUT|CONNECT_TIMEOUT|SOCKET)|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN)$/.test(code)
    ? code : undefined;
}

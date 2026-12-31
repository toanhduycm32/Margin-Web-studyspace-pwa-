import { createServer, type ServerResponse } from "node:http";
import { once } from "node:events";
import { afterEach, expect, it, vi } from "vitest";
import { inferenceTransport, networkFailureCode } from "./local-stream";
import { studyInference } from "./autonomous-study-provider";
import { nemotronResponseModel } from "./nemotron-study-profile";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

it("does not derive a deadline across 180 and 900 seconds before headers, reasoning or body", async () => {
  vi.useFakeTimers();
  vi.stubEnv("NVIDIA_API_KEY", "test-only");
  vi.stubEnv("APP_ORIGIN", "http://localhost:3000");
  vi.stubEnv("VERCEL", undefined);
  vi.stubEnv("MARGIN_STUDY_PROFILE", undefined);
  const timeout = vi.spyOn(AbortSignal, "timeout");
  const encoder = new TextEncoder();
  let stream!: ReadableStreamDefaultController<Uint8Array>;
  const headers = Promise.withResolvers<Response>();
  const send = vi.fn<typeof fetch>(() => headers.promise);
  const controller = new AbortController();
  const done = studyInference("nemotron", nemotronResponseModel, "fixture", 0, () => {}, send,
    { signal: controller.signal, quality: true, nemotronOnly: true });
  await vi.advanceTimersByTimeAsync(901_000);
  expect(send.mock.calls[0][1]?.signal).toBe(controller.signal);
  headers.resolve(new Response(new ReadableStream<Uint8Array>({ start(value) { stream = value; } }),
    { headers: { "Content-Type": "text/event-stream" } }));
  await vi.advanceTimersByTimeAsync(181_000);
  const data = (delta: object, finish_reason?: string) => stream.enqueue(encoder.encode("data: " +
    JSON.stringify({ model: nemotronResponseModel, choices: [{ delta, finish_reason }] }) + "\n\n"));
  data({ reasoning_content: "reasoning" });
  await vi.advanceTimersByTimeAsync(901_000);
  data({ content: "{" });
  await vi.advanceTimersByTimeAsync(901_000);
  data({ content: "}" }, "stop");
  stream.enqueue(encoder.encode("data: [DONE]\n\n"));
  stream.close();
  await expect(done).resolves.toMatchObject({ result: {}, meta: { reasoningObserved: true, finish: "stop" } });
  expect(controller.signal.aborted).toBe(false);
  expect(timeout).not.toHaveBeenCalled();
});

it("distinguishes an explicit stop from a connection lost after HTTP 200", async () => {
  const reached = Promise.withResolvers<void>();
  const lost = Promise.withResolvers<ServerResponse>();
  const server = createServer((req, res) => {
    if (req.url === "/stop") {
      reached.resolve();
      return;
    }
    res.writeHead(200, { "Content-Type": "text/plain" });
    res.write("first");
    res.flushHeaders();
    lost.resolve(res);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  expect(address && typeof address !== "string").toBe(true);
  const url = "http://127.0.0.1:" + (address as { port: number }).port;
  try {
    const stop = new AbortController();
    const pending = fetch(url + "/stop", { ...inferenceTransport(), signal: stop.signal });
    const rejected = expect(pending).rejects.toMatchObject({ name: "AbortError" });
    await reached.promise;
    stop.abort();
    await rejected;
    const response = await fetch(url + "/lost", { method: "GET", ...inferenceTransport() });
    expect(response.status).toBe(200);
    (await lost.promise).destroy();
    const failure = await response.text().then(() => null, networkFailureCode);
    expect(failure).toBe("UND_ERR_SOCKET");
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

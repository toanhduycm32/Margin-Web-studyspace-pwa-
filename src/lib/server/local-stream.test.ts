import { createServer } from "node:http";
import { once } from "node:events";
import { expect, it } from "vitest";
import { Agent } from "undici";
import { networkFailureCode, streamTransport } from "./local-stream";

it("keeps hosted fetch unchanged and honors delayed local headers, stream and cancellation", async () => {
  const policy = { localLongRunning: true, stream: true, idleTimeoutMs: 900_000 };
  expect(streamTransport({ ...policy, localLongRunning: false })).toEqual({});
  expect(streamTransport({ ...policy, stream: false })).toEqual({});
  const server = createServer((req, res) => {
    if (req.url === "/silent") return;
    setTimeout(() => {
      if (res.destroyed) return;
      res.write("first");
      setTimeout(() => res.end("last"), 90);
    }, 160);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  const baseline = new Agent({ headersTimeout: 40 });
  try {
    if (!address || typeof address === "string") throw Error("Missing loopback port");
    const url = "http://127.0.0.1:" + address.port;
    const short = { method: "POST", dispatcher: baseline.compose(next => (opts, handler) =>
      next({ ...opts, headersTimeout: 40 }, handler)) };
    const code = await fetch(url + "/silent", { ...short, signal: AbortSignal.timeout(4_000) }).then(() => "unexpected", networkFailureCode);
    expect(code).toBe("UND_ERR_HEADERS_TIMEOUT");
    const local = { method: "POST", ...streamTransport(policy) };
    expect(await (await fetch(url, local)).text()).toBe("firstlast");
    await expect(fetch(url, { ...local, signal: AbortSignal.timeout(30) })).rejects.toMatchObject({ name: "TimeoutError" });
    expect(networkFailureCode(new Error("ignored", { cause: { code: "private" } }))).toBeUndefined();
  } finally {
    await baseline.close();
    server.close();
    server.closeAllConnections();
  }
}, 8_000);

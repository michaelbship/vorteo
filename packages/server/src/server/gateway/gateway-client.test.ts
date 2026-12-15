import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, expect, test, vi } from "vitest";

import { createGatewayClient, gatewaySender, type GatewayFetch } from "./gateway-client.js";

const KEY = `sk-gateway-${"synthetic".repeat(4)}`;
const servers: Server[] = [];

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map((server) => new Promise<void>((done) => server.close(() => done()))),
  );
});

/** A stand-in gateway on this machine. Records each request's path and authorization. */
async function fakeGateway(
  answer: (request: IncomingMessage) => { status: number; body?: string; location?: string },
): Promise<{ address: string; requests: Array<{ path?: string; authorization?: string }> }> {
  const requests: Array<{ path?: string; authorization?: string }> = [];
  const server = createServer((request, response) => {
    requests.push({ path: request.url, authorization: request.headers.authorization });
    const { status, body, location } = answer(request);
    response.writeHead(status, location ? { location } : { "content-type": "application/json" });
    response.end(body ?? "");
  });
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", () => done()));
  return { address: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, requests };
}

const client = createGatewayClient({ fetch: gatewaySender(fetch) });

test("asks a gateway on this machine for its models, with the key as a bearer token", async () => {
  const gateway = await fakeGateway(() => ({
    status: 200,
    body: JSON.stringify({ data: [{ id: "claude-test-model" }, { id: "gpt-test-model" }] }),
  }));
  expect(await client.listModels(`${gateway.address}/v1`, KEY, { plainHttp: false })).toEqual({
    outcome: "ok",
    models: ["claude-test-model", "gpt-test-model"],
  });
  expect(gateway.requests).toEqual([{ path: "/v1/models", authorization: `Bearer ${KEY}` }]);
});

test("does not follow a redirect, so the key never reaches the redirect's target", async () => {
  const target = await fakeGateway(() => ({ status: 200, body: JSON.stringify({ data: [] }) }));
  const gateway = await fakeGateway(() => ({
    status: 302,
    location: `${target.address}/v1/models`,
  }));
  expect(await client.listModels(gateway.address, KEY, { plainHttp: false })).toEqual({
    outcome: "bad_answer",
  });
  expect(target.requests).toEqual([]);
});

test("an answer over 2 MB, with more than 2,000 models or with an unusable id is a bad answer", async () => {
  const answers = [
    JSON.stringify({ data: [{ id: "m" }], padding: "x".repeat(3 * 1024 * 1024) }),
    JSON.stringify({ data: Array.from({ length: 2_001 }, (_, index) => ({ id: `m-${index}` })) }),
    JSON.stringify({ data: [{ id: "m".repeat(257) }] }),
    JSON.stringify({ data: [{ id: "has space" }] }),
  ];
  for (const body of answers) {
    const answering = createGatewayClient({
      fetch: async () => new Response(body, { status: 200 }),
    });
    expect(
      await answering.listModels("https://gw.example.test", KEY, { plainHttp: false }),
    ).toEqual({ outcome: "bad_answer" });
  }
});

test("sends nothing over plain http to another machine unless the account allows it", async () => {
  const send = vi.fn<GatewayFetch>(
    async () => new Response(JSON.stringify({ data: [{ id: "m" }] }), { status: 200 }),
  );
  const guarded = createGatewayClient({ fetch: send });
  expect(await guarded.listModels("http://gw.example.test", KEY, { plainHttp: false })).toEqual({
    outcome: "refused",
  });
  expect(send).not.toHaveBeenCalled();
  expect(await guarded.listModels("http://gw.example.test", KEY, { plainHttp: true })).toEqual({
    outcome: "ok",
    models: ["m"],
  });
});

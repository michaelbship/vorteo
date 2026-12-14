import { expect, test, vi } from "vitest";
import type { GatewayClient } from "./gateway-client.js";
import { answerGatewayTest } from "./gateway-test.js";

const base = {
  type: "provider.gateway.test.request" as const,
  requestId: "request-gateway-test",
  address: "https://GATEWAY.example.test:443/api/v1/",
  key: "fixture-gateway-test-key",
};

test("calls only the bounded client with the canonical address and correlates its typed result", async () => {
  const listModels = vi
    .fn<GatewayClient["listModels"]>()
    .mockResolvedValue({ outcome: "ok", models: ["model-a"] });
  expect(await answerGatewayTest(base, { listModels })).toEqual({
    type: "provider.gateway.test.response",
    payload: { requestId: base.requestId, outcome: "ok", models: ["model-a"] },
  });
  expect(listModels).toHaveBeenCalledExactlyOnceWith("https://gateway.example.test/api", base.key, {
    plainHttp: false,
  });
});

test.each([
  [{ address: "https://user@gateway.example.test" }, "unreachable"],
  [{ address: "https://gateway.example.test/?token=ignored" }, "unreachable"],
  [{ address: "http://192.168.1.20:4000" }, "refused"],
  [{ key: "invalid\nfixture" }, "key_rejected"],
] as const)(
  "rejects malformed or unapproved input before calling the gateway client",
  async (patch, outcome) => {
    const listModels = vi.fn<GatewayClient["listModels"]>();
    expect(await answerGatewayTest({ ...base, ...patch }, { listModels })).toEqual({
      type: "provider.gateway.test.response",
      payload: { requestId: base.requestId, outcome },
    });
    expect(listModels).not.toHaveBeenCalled();
  },
);

test("forwards explicit plaintext consent and handles an adapter error without showing its details", async () => {
  const address = "http://192.168.1.20:4000";
  const listModels = vi
    .fn<GatewayClient["listModels"]>()
    .mockRejectedValue(new Error("fixture failure"));
  expect(await answerGatewayTest({ ...base, address, plainHttp: true }, { listModels })).toEqual({
    type: "provider.gateway.test.response",
    payload: { requestId: base.requestId, outcome: "unreachable" },
  });
  expect(listModels).toHaveBeenCalledExactlyOnceWith(address, base.key, { plainHttp: true });
});

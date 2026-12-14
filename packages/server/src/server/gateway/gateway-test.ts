import type {
  ProviderGatewayTestRequest,
  ProviderGatewayTestResponse,
} from "@getpaseo/protocol/provider-gateway-test";
import { gatewayAddressAllowed } from "./gateway-address.js";
import {
  createGatewayClient,
  gatewaySender,
  isGatewayKey,
  normalizeGatewayAddress,
  type GatewayClient,
  type GatewayListResult,
} from "./gateway-client.js";

const gatewayClient = createGatewayClient({ fetch: gatewaySender(fetch) });

async function listForTest(
  input: ProviderGatewayTestRequest,
  client: GatewayClient,
): Promise<GatewayListResult> {
  const address = normalizeGatewayAddress(input.address);
  if (!address) return { outcome: "unreachable" };
  const plainHttp = input.plainHttp === true;
  if (!gatewayAddressAllowed(address, plainHttp)) return { outcome: "refused" };
  if (!isGatewayKey(input.key)) return { outcome: "key_rejected" };
  try {
    return await client.listModels(address, input.key, { plainHttp });
  } catch {
    return { outcome: "unreachable" };
  }
}

/**
 * One direct model-list request using the supplied key. There is no key store or cache here.
 * KNOWN-LIMITATION(gateway-test-sends-typed-key): the Test sends the typed key once to the typed address (https, or plain http to this machine or with the owner's opt-in, never following a redirect), so any client with `daemon.manage` can use this daemon to probe an address with a key it supplies; accepted because only the owner's session reaches it through the coordinator and the key is the caller's own; to close: restrict Test to addresses of saved or about-to-be-saved gateways.
 */
export async function answerGatewayTest(
  input: ProviderGatewayTestRequest,
  client: GatewayClient = gatewayClient,
): Promise<ProviderGatewayTestResponse> {
  const result = await listForTest(input, client);
  return {
    type: "provider.gateway.test.response",
    payload: { ...result, requestId: input.requestId },
  };
}

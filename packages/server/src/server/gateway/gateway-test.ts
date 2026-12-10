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

/** One direct model-list request using the supplied key. There is no key store or cache here. */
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

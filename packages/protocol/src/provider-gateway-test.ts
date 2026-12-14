import { z } from "zod";

const GatewayListSuccessSchema = z.object({
  outcome: z.literal("ok"),
  models: z.array(z.string()),
});
const gatewayListFailureSchemas = (
  ["unreachable", "key_rejected", "bad_answer", "refused"] as const
).map((outcome) => z.object({ outcome: z.literal(outcome) }));
export const GatewayListResultSchema = z.discriminatedUnion("outcome", [
  GatewayListSuccessSchema,
  ...gatewayListFailureSchemas,
]);
export type GatewayListResult = z.infer<typeof GatewayListResultSchema>;

export const GATEWAY_TEST_MAX_ADDRESS_LENGTH = 2_048;
export const GATEWAY_TEST_MAX_KEY_LENGTH = 4_096;

export const ProviderGatewayTestRequestSchema = z.object({
  type: z.literal("provider.gateway.test.request"),
  address: z.string().min(1).max(GATEWAY_TEST_MAX_ADDRESS_LENGTH),
  key: z.string().min(1).max(GATEWAY_TEST_MAX_KEY_LENGTH),
  plainHttp: z.boolean().optional(),
  requestId: z.string().min(1),
});
export type ProviderGatewayTestRequest = z.infer<typeof ProviderGatewayTestRequestSchema>;

export const ProviderGatewayTestResponseSchema = z.object({
  type: z.literal("provider.gateway.test.response"),
  payload: z.discriminatedUnion("outcome", [
    GatewayListSuccessSchema.extend({ requestId: z.string() }),
    ...gatewayListFailureSchemas.map((schema) => schema.extend({ requestId: z.string() })),
  ]),
});
export type ProviderGatewayTestResponse = z.infer<typeof ProviderGatewayTestResponseSchema>;

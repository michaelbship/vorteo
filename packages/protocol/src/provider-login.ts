import { z } from "zod";
import type { JsonValue } from "./agent-types.js";

export const JsonValueSchema: z.ZodType<JsonValue> = z.json() as unknown as z.ZodType<JsonValue>;

export const ProviderAccountLoginModeSchema = z.enum([
  "oauth-code",
  "device-code",
  "api-key",
  "none",
]);
export type ProviderAccountLoginMode = z.infer<typeof ProviderAccountLoginModeSchema>;

export const ProviderAccountOptionFieldSchema = z.object({
  key: z.string(),
  label: z.string(),
  kind: z.enum(["text", "url", "boolean"]),
  required: z.boolean().optional(),
  placeholder: z.string().optional(),
  description: z.string().optional(),
  defaultValue: z.union([z.string(), z.boolean()]).optional(),
});
export type ProviderAccountOptionField = z.infer<typeof ProviderAccountOptionFieldSchema>;

export const ProviderAccountMetadataSchema = z.object({
  loginMode: ProviderAccountLoginModeSchema,
  fields: z.array(ProviderAccountOptionFieldSchema).optional(),
  perEnvironmentSignIn: z.boolean().optional(),
  signInButtonLabel: z.string().optional(),
  codeInputPrompt: z.string().optional(),
  startFailureMessage: z.string().optional(),
});
export type ProviderAccountMetadata = z.infer<typeof ProviderAccountMetadataSchema>;

export const CodexAccountCreateRequestSchema = z.object({
  type: z.literal("provider.codex.create_account.request"),
  requestId: z.string(),
  creationId: z.string().uuid(),
  name: z.string().min(1).max(100),
});
export const CodexAccountCreateResponseSchema = z.object({
  type: z.literal("provider.codex.create_account.response"),
  payload: z.object({ requestId: z.string(), providerId: z.string(), name: z.string() }),
});

export const ProviderLoginStateSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("idle") }),
  z.object({ status: z.literal("starting"), attemptId: z.string() }),
  z.object({
    status: z.literal("waiting"),
    attemptId: z.string(),
    verificationUrl: z.string(),
    userCode: z.string(),
    inputRequired: z.boolean().optional(),
    expiresAt: z.string(),
  }),
  z.object({ status: z.literal("verifying"), attemptId: z.string() }),
  z.object({
    status: z.literal("succeeded"),
    attemptId: z.string(),
    accountLabel: z.string().nullable(),
  }),
  z.object({ status: z.literal("failed"), attemptId: z.string(), message: z.string() }),
  z.object({ status: z.literal("cancelled"), attemptId: z.string() }),
]);
export type ProviderLoginState = z.infer<typeof ProviderLoginStateSchema>;

export const ProviderLoginReadRequestSchema = z.object({
  type: z.literal("provider.login.read.request"),
  requestId: z.string(),
  providerId: z.string(),
});
export const ProviderLoginStartRequestSchema = z.object({
  type: z.literal("provider.login.start.request"),
  requestId: z.string(),
  providerId: z.string(),
});
export const ProviderLoginCancelRequestSchema = z.object({
  type: z.literal("provider.login.cancel.request"),
  requestId: z.string(),
  providerId: z.string(),
  attemptId: z.string(),
});
export const ProviderLoginReadResponseSchema = z.object({
  type: z.literal("provider.login.read.response"),
  payload: z.object({ requestId: z.string(), state: ProviderLoginStateSchema }),
});
export const ProviderLoginStartResponseSchema = z.object({
  type: z.literal("provider.login.start.response"),
  payload: z.object({ requestId: z.string(), state: ProviderLoginStateSchema }),
});
export const ProviderLoginCancelResponseSchema = z.object({
  type: z.literal("provider.login.cancel.response"),
  payload: z.object({ requestId: z.string(), state: ProviderLoginStateSchema }),
});

/** "full" uses Claude's web sign-in, whose OAuth grant also authorizes usage. Absent means setup-token. */
export const ClaudeSignInSchema = z.enum(["setup-token", "full"]);
export type ClaudeSignIn = z.infer<typeof ClaudeSignInSchema>;

export const ClaudeAccountCreateRequestSchema = z.object({
  type: z.literal("provider.claude.create_account.request"),
  requestId: z.string(),
  creationId: z.string().uuid(),
  name: z.string().min(1).max(100),
  signIn: ClaudeSignInSchema.optional(),
});
export const ClaudeAccountCreateResponseSchema = z.object({
  type: z.literal("provider.claude.create_account.response"),
  payload: z.object({ requestId: z.string(), providerId: z.string(), name: z.string() }),
});
/**
 * Creates a model gateway account binding: its own Claude folder, the gateway mark and the
 * address. The key is delivered separately. Requires `features.gatewayAccountCreation`.
 */
export const GatewayAccountCreateRequestSchema = z.strictObject({
  type: z.literal("provider.gateway.create_account.request"),
  requestId: z.string(),
  creationId: z.string().uuid(),
  name: z.string().min(1).max(100),
  address: z.string().min(1).max(2048),
  plainHttp: z.boolean().optional(),
});
export type GatewayAccountCreateInput = Omit<
  z.infer<typeof GatewayAccountCreateRequestSchema>,
  "type" | "requestId"
>;
export const GatewayAccountCreateResponseSchema = z.object({
  type: z.literal("provider.gateway.create_account.response"),
  payload: z.object({ requestId: z.string(), providerId: z.string(), name: z.string() }),
});
export type GatewayAccountCreated = Omit<
  z.infer<typeof GatewayAccountCreateResponseSchema>["payload"],
  "requestId"
>;
/**
 * Switches an existing managed Claude binding to full web sign-in in place, keeping its provider
 * ID and CLAUDE_CONFIG_DIR. The daemon applies it only after the installation definition already
 * records `signIn: "full"`, which the coordinator writes after a verified sign-in. A missing
 * binding is created as a full sign-in account. Requires `features.claudeSignInUpgrade`.
 */
export const ClaudeAccountUpgradeRequestSchema = z.object({
  type: z.literal("provider.claude.upgrade_account.request"),
  requestId: z.string(),
  creationId: z.string().uuid(),
  name: z.string().min(1).max(100),
});
export const ClaudeAccountUpgradeResponseSchema = z.object({
  type: z.literal("provider.claude.upgrade_account.response"),
  payload: z.object({ requestId: z.string(), providerId: z.string(), name: z.string() }),
});
export const ProviderLoginSubmitRequestSchema = z.object({
  type: z.literal("provider.login.submit_code.request"),
  requestId: z.string(),
  providerId: z.string(),
  attemptId: z.string(),
  code: z
    .string()
    .min(1)
    .max(4096)
    .regex(/^[!-~]+$/),
});
export const ProviderLoginSubmitResponseSchema = z.object({
  type: z.literal("provider.login.submit_code.response"),
  payload: z.object({ requestId: z.string(), state: ProviderLoginStateSchema }),
});

/**
 * Creates a generic plugin-owned provider account binding with optional validated provider
 * options. Requires `features.genericAccountCreation`.
 */
export const ProviderAccountCreateRequestSchema = z.strictObject({
  type: z.literal("provider.account.create.request"),
  requestId: z.string(),
  baseProviderId: z.string().min(1).max(64),
  creationId: z.string().uuid(),
  name: z.string().min(1).max(100),
  options: z.record(z.string(), JsonValueSchema).optional(),
});
export type ProviderAccountCreateRequest = z.infer<typeof ProviderAccountCreateRequestSchema>;
export type ProviderAccountCreateInput = Omit<ProviderAccountCreateRequest, "type" | "requestId">;

export const ProviderAccountCreateResponseSchema = z.object({
  type: z.literal("provider.account.create.response"),
  payload: z.object({ requestId: z.string(), providerId: z.string(), name: z.string() }),
});
export type ProviderAccountCreateResponse = z.infer<typeof ProviderAccountCreateResponseSchema>;
export type ProviderAccountCreated = Omit<ProviderAccountCreateResponse["payload"], "requestId">;

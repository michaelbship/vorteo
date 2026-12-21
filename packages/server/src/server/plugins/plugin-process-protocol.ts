import type { PluginHookAgent } from "@getpaseo/plugin/server";
import type { JsonValue } from "@getpaseo/protocol/agent-types";
import { JsonValueSchema, ProviderAccountLoginModeSchema } from "@getpaseo/protocol/provider-login";
import { UsageScopeSchema, type UsageScope } from "@getpaseo/plugin/server/usage";
import type {
  ProviderAccountLoginChallenge,
  ProviderAccountMetadata,
  ProviderConnectRequest,
  ProviderCatalogOptions,
  ProviderEvent,
  ProviderInput,
  ProviderLaunch,
  ProviderStatusRequest,
} from "@getpaseo/plugin/server/provider";
import {
  ProviderEventSchema,
  ProviderInputSchema,
  ProviderLaunchSchema,
} from "@getpaseo/plugin/server/provider";
import { z } from "zod";

export interface PluginProviderAccountsMetadata extends ProviderAccountMetadata {
  hasValidateOptions?: boolean;
  hasValidateEnv?: boolean;
  hasPrepareDirectory?: boolean;
  hasOpenLoginSession?: boolean;
  hasSignOut?: boolean;
}

export interface PluginProviderMetadata {
  requiresConfiguration?: boolean;
  hasDeviceLogin?: boolean;
  hasCatalogCacheKey?: boolean;
  hasStatus?: boolean;
  command?: readonly [string, ...string[]];
  accounts?: PluginProviderAccountsMetadata;
  id: string;
  label: string;
  description?: string;
  iconPath?: string;
}

export interface PluginUsageSourceMetadata {
  id: string;
  label: string;
  icon?: string;
}

export type PluginProcessRequest =
  | { type: "tool.call"; requestId: string; agent: PluginHookAgent; name: string; input: unknown }
  | { type: "tool.cancel"; requestId: string }
  | { type: "tools.detach"; agentId: string }
  | {
      type: "provider.status";
      requestId: string;
      providerId: string;
      request: ProviderStatusRequest;
    }
  | {
      type: "initialize";
      pluginId: string;
      bundle: string;
      appVersion: string;
      pluginDirectory: string;
      settingsDirectory?: string;
    }
  | {
      type: "provider.catalog_key";
      requestId: string;
      providerId: string;
      options: ProviderCatalogOptions;
    }
  | { type: "hook"; requestId: string; name: string; input: unknown }
  | { type: "hook.cancel"; requestId: string }
  | { type: "usage.fetch"; requestId: string; sourceId: string; input: unknown }
  | { type: "usage.discover"; requestId: string; sourceId: string; scope: UsageScope }
  | { type: "invoke"; requestId: string; method: string; input: unknown }
  | {
      type: "subscribe";
      requestId: string;
      subscriptionId: string;
      method: string;
      input: unknown;
    }
  | { type: "unsubscribe"; subscriptionId: string }
  | {
      type: "provider.accounts.validateOptions";
      requestId: string;
      providerId: string;
      options?: Record<string, JsonValue>;
    }
  | {
      type: "provider.accounts.buildEnv";
      requestId: string;
      providerId: string;
      accountDir: string;
      options?: Record<string, JsonValue>;
    }
  | {
      type: "provider.accounts.validateEnv";
      requestId: string;
      providerId: string;
      env: Record<string, string>;
      accountDir: string;
      options?: Record<string, JsonValue>;
    }
  | {
      type: "provider.accounts.prepareDirectory";
      requestId: string;
      providerId: string;
      accountDir: string;
      realHome: string;
    }
  | {
      type: "provider.accounts.signOut";
      requestId: string;
      providerId: string;
      launch: ProviderLaunch;
      accountDir: string;
    }
  | {
      type: "provider.accounts.login.open";
      requestId: string;
      providerId: string;
      launch: ProviderLaunch;
      accountDir: string;
    }
  | { type: "provider.accounts.login.start"; requestId: string; sessionId: string }
  | {
      type: "provider.accounts.login.submitCode";
      requestId: string;
      sessionId: string;
      code: string;
    }
  | { type: "provider.accounts.login.readAccountLabel"; requestId: string; sessionId: string }
  | { type: "provider.accounts.login.cancel"; requestId: string; sessionId: string }
  | { type: "provider.accounts.login.dispose"; requestId: string; sessionId: string }
  | {
      type: "provider.connect";
      providerId: string;
      connectionId: string;
      request: ProviderConnectRequest;
    }
  | {
      type: "provider.send";
      connectionId: string;
      acceptanceId: string;
      input: ProviderInput;
    }
  | { type: "provider.close"; connectionId: string }
  | { type: "shutdown" }
  | { type: "paseo_frame"; data: string | Uint8Array; isBinary: boolean }
  | { type: "paseo_close" };

export type PluginProcessMessage =
  | { type: "settings.changed"; settingsId: string }
  | { type: "hooks.changed"; hooks: string[] }
  | {
      type: "ready";
      methods: string[];
      subscriptions?: string[];
      providers: PluginProviderMetadata[];
      usageSources?: PluginUsageSourceMetadata[];
      hooks?: string[];
    }
  | { type: "result"; requestId: string; output: unknown }
  | { type: "error"; requestId: string; error: string }
  | { type: "fatal"; error: string }
  | { type: "subscription.event"; subscriptionId: string; event: unknown }
  | { type: "subscription.closed"; subscriptionId: string; error?: string }
  | {
      type: "provider.connected";
      connectionId: string;
      version: number;
      capabilities: readonly string[];
    }
  | { type: "provider.connect_failed"; connectionId: string; error: string }
  | { type: "provider.accepted"; connectionId: string; acceptanceId: string }
  | {
      type: "provider.rejected";
      connectionId: string;
      acceptanceId: string;
      error: string;
    }
  | { type: "provider.event"; connectionId: string; event: ProviderEvent }
  | { type: "provider.closed"; connectionId: string; error?: string }
  | { type: "provider.accounts.login.complete"; sessionId: string; succeeded: boolean }
  | { type: "paseo_frame"; data: string | Uint8Array; isBinary: boolean }
  | { type: "paseo_close" };

const hooksSchema = z.array(z.string());

const providerAccountOptionFieldSchema = z
  .object({
    key: z.string(),
    label: z.string(),
    kind: z.enum(["text", "url", "boolean"]),
    required: z.boolean().optional(),
    placeholder: z.string().optional(),
    description: z.string().optional(),
    defaultValue: z.union([z.string(), z.boolean()]).optional(),
  })
  .strict();

const providerAccountMetadataSchema = z
  .object({
    loginMode: ProviderAccountLoginModeSchema,
    fields: z.array(providerAccountOptionFieldSchema).optional(),
    signInButtonLabel: z.string().optional(),
    codeInputPrompt: z.string().optional(),
    startFailureMessage: z.string().optional(),
    hasValidateOptions: z.boolean().optional(),
    hasValidateEnv: z.boolean().optional(),
    hasPrepareDirectory: z.boolean().optional(),
    hasOpenLoginSession: z.boolean().optional(),
    hasSignOut: z.boolean().optional(),
  })
  .strict();

const providerMetadataSchema = z
  .object({
    id: z.string().min(1),
    label: z.string().min(1),
    description: z.string().optional(),
    iconPath: z.string().optional(),
    requiresConfiguration: z.boolean().optional(),
    hasDeviceLogin: z.boolean().optional(),
    hasCatalogCacheKey: z.boolean().optional(),
    hasStatus: z.boolean().optional(),
    command: z.tuple([z.string().min(1)], z.string()).optional(),
    accounts: providerAccountMetadataSchema.optional(),
  })
  .strict();

export const providerAccountValidateOptionsResultSchema = z.discriminatedUnion("ok", [
  z
    .object({
      ok: z.literal(true),
      value: z.record(z.string(), JsonValueSchema).optional(),
    })
    .strict(),
  z.object({ ok: z.literal(false), error: z.string() }).strict(),
]);

export const providerAccountBuildEnvResultSchema = z
  .object({ env: z.record(z.string(), z.string()) })
  .strict();

export const providerAccountValidateEnvResultSchema = z.object({ valid: z.boolean() }).strict();

export const providerAccountOkResultSchema = z.object({ ok: z.literal(true) }).strict();

export const providerAccountSignOutResultSchema = z
  .object({ warning: z.string().optional() })
  .strict();

export const providerAccountLoginOpenResultSchema = z
  .object({
    sessionId: z.string().min(1),
    scope: z.string(),
    hasSubmitCode: z.boolean().optional(),
    hasReadAccountLabel: z.boolean().optional(),
  })
  .strict();

export const providerAccountLoginChallengeSchema: z.ZodType<ProviderAccountLoginChallenge> = z
  .object({
    verificationUrl: z.string(),
    userCode: z.string(),
    inputRequired: z.boolean().optional(),
  })
  .strict();

export const providerAccountLoginLabelResultSchema = z
  .object({ label: z.string().nullable() })
  .strict();
const usageSourceMetadataSchema = z
  .object({
    id: z.string().min(1),
    label: z.string().min(1),
    icon: z.string().optional(),
  })
  .strict();
const providerConnectRequestSchema = z
  .object({
    launch: ProviderLaunchSchema.optional(),
    versions: z.array(z.number().int().positive()),
    capabilities: z.array(z.string()),
  })
  .strict();
const frameFields = {
  data: z.union([z.string(), z.instanceof(Uint8Array)]),
  isBinary: z.boolean(),
};

export const PluginProcessRequestSchema: z.ZodType<PluginProcessRequest> = z.discriminatedUnion(
  "type",
  [
    z
      .object({
        type: z.literal("tool.call"),
        requestId: z.string(),
        agent: z
          .object({
            id: z.string(),
            workspaceId: z.string().nullable(),
            parentAgentId: z.string().nullable(),
            provider: z.string(),
            cwd: z.string(),
            title: z.string().nullable(),
          })
          .strict(),
        name: z.string(),
        input: z.unknown(),
      })
      .strict(),
    z.object({ type: z.literal("tool.cancel"), requestId: z.string() }).strict(),
    z.object({ type: z.literal("tools.detach"), agentId: z.string() }).strict(),
    z
      .object({
        type: z.literal("provider.status"),
        requestId: z.string().min(1),
        providerId: z.string().min(1),
        request: z.object({ launch: ProviderLaunchSchema.optional() }).strict(),
      })
      .strict(),
    z
      .object({
        type: z.literal("initialize"),
        pluginId: z.string().min(1),
        bundle: z.string(),
        appVersion: z.string(),
        pluginDirectory: z.string(),
        settingsDirectory: z.string().optional(),
      })
      .strict(),
    z
      .object({
        type: z.literal("provider.catalog_key"),
        requestId: z.string().min(1),
        providerId: z.string().min(1),
        options: z.discriminatedUnion("scope", [
          z
            .object({
              scope: z.literal("global"),
              force: z.boolean().optional(),
              launch: ProviderLaunchSchema.optional(),
            })
            .strict(),
          z
            .object({
              scope: z.literal("workspace"),
              cwd: z.string(),
              force: z.boolean().optional(),
              launch: ProviderLaunchSchema.optional(),
            })
            .strict(),
        ]),
      })
      .strict(),
    z
      .object({
        type: z.literal("hook"),
        requestId: z.string(),
        name: z.string(),
        input: z.unknown(),
      })
      .strict(),
    z.object({ type: z.literal("hook.cancel"), requestId: z.string() }).strict(),
    z
      .object({
        type: z.literal("usage.fetch"),
        requestId: z.string(),
        sourceId: z.string(),
        input: z.unknown(),
      })
      .strict(),
    z
      .object({
        type: z.literal("usage.discover"),
        requestId: z.string(),
        sourceId: z.string(),
        scope: UsageScopeSchema,
      })
      .strict(),
    z
      .object({
        type: z.literal("invoke"),
        requestId: z.string().min(1),
        method: z.string().min(1),
        input: z.unknown(),
      })
      .strict(),
    z
      .object({
        type: z.literal("subscribe"),
        requestId: z.string().min(1),
        subscriptionId: z.string().min(1),
        method: z.string().min(1),
        input: z.unknown(),
      })
      .strict(),
    z.object({ type: z.literal("unsubscribe"), subscriptionId: z.string().min(1) }).strict(),
    z
      .object({
        type: z.literal("provider.accounts.validateOptions"),
        requestId: z.string().min(1),
        providerId: z.string().min(1),
        options: z.record(z.string(), JsonValueSchema).optional(),
      })
      .strict(),
    z
      .object({
        type: z.literal("provider.accounts.buildEnv"),
        requestId: z.string().min(1),
        providerId: z.string().min(1),
        accountDir: z.string().min(1),
        options: z.record(z.string(), JsonValueSchema).optional(),
      })
      .strict(),
    z
      .object({
        type: z.literal("provider.accounts.validateEnv"),
        requestId: z.string().min(1),
        providerId: z.string().min(1),
        env: z.record(z.string(), z.string()),
        accountDir: z.string().min(1),
        options: z.record(z.string(), JsonValueSchema).optional(),
      })
      .strict(),
    z
      .object({
        type: z.literal("provider.accounts.prepareDirectory"),
        requestId: z.string().min(1),
        providerId: z.string().min(1),
        accountDir: z.string().min(1),
        realHome: z.string().min(1),
      })
      .strict(),
    z
      .object({
        type: z.literal("provider.accounts.signOut"),
        requestId: z.string().min(1),
        providerId: z.string().min(1),
        launch: ProviderLaunchSchema,
        accountDir: z.string().min(1),
      })
      .strict(),
    z
      .object({
        type: z.literal("provider.accounts.login.open"),
        requestId: z.string().min(1),
        providerId: z.string().min(1),
        launch: ProviderLaunchSchema,
        accountDir: z.string().min(1),
      })
      .strict(),
    z
      .object({
        type: z.literal("provider.accounts.login.start"),
        requestId: z.string().min(1),
        sessionId: z.string().min(1),
      })
      .strict(),
    z
      .object({
        type: z.literal("provider.accounts.login.submitCode"),
        requestId: z.string().min(1),
        sessionId: z.string().min(1),
        code: z.string(),
      })
      .strict(),
    z
      .object({
        type: z.literal("provider.accounts.login.readAccountLabel"),
        requestId: z.string().min(1),
        sessionId: z.string().min(1),
      })
      .strict(),
    z
      .object({
        type: z.literal("provider.accounts.login.cancel"),
        requestId: z.string().min(1),
        sessionId: z.string().min(1),
      })
      .strict(),
    z
      .object({
        type: z.literal("provider.accounts.login.dispose"),
        requestId: z.string().min(1),
        sessionId: z.string().min(1),
      })
      .strict(),
    z
      .object({
        type: z.literal("provider.connect"),
        providerId: z.string().min(1),
        connectionId: z.string().min(1),
        request: providerConnectRequestSchema,
      })
      .strict(),
    z
      .object({
        type: z.literal("provider.send"),
        connectionId: z.string().min(1),
        acceptanceId: z.string().min(1),
        input: ProviderInputSchema,
      })
      .strict(),
    z.object({ type: z.literal("provider.close"), connectionId: z.string().min(1) }).strict(),
    z.object({ type: z.literal("shutdown") }).strict(),
    z.object({ type: z.literal("paseo_frame"), ...frameFields }).strict(),
    z.object({ type: z.literal("paseo_close") }).strict(),
  ],
);

export const PluginProcessMessageSchema: z.ZodType<PluginProcessMessage> = z.discriminatedUnion(
  "type",
  [
    z.object({ type: z.literal("settings.changed"), settingsId: z.string() }).strict(),
    z.object({ type: z.literal("hooks.changed"), hooks: hooksSchema }).strict(),
    z
      .object({
        type: z.literal("ready"),
        methods: z.array(z.string()),
        subscriptions: z.array(z.string()).optional(),
        providers: z.array(providerMetadataSchema),
        usageSources: z.array(usageSourceMetadataSchema).optional(),
        hooks: hooksSchema.optional(),
      })
      .strict(),
    z
      .object({ type: z.literal("result"), requestId: z.string().min(1), output: z.unknown() })
      .strict(),
    z
      .object({ type: z.literal("error"), requestId: z.string().min(1), error: z.string() })
      .strict(),
    z.object({ type: z.literal("fatal"), error: z.string() }).strict(),
    z
      .object({
        type: z.literal("subscription.event"),
        subscriptionId: z.string().min(1),
        event: z.unknown(),
      })
      .strict(),
    z
      .object({
        type: z.literal("subscription.closed"),
        subscriptionId: z.string().min(1),
        error: z.string().optional(),
      })
      .strict(),
    z
      .object({
        type: z.literal("provider.connected"),
        connectionId: z.string().min(1),
        version: z.number().int().positive(),
        capabilities: z.array(z.string()),
      })
      .strict(),
    z
      .object({
        type: z.literal("provider.connect_failed"),
        connectionId: z.string().min(1),
        error: z.string(),
      })
      .strict(),
    z
      .object({
        type: z.literal("provider.accepted"),
        connectionId: z.string().min(1),
        acceptanceId: z.string().min(1),
      })
      .strict(),
    z
      .object({
        type: z.literal("provider.rejected"),
        connectionId: z.string().min(1),
        acceptanceId: z.string().min(1),
        error: z.string(),
      })
      .strict(),
    z
      .object({
        type: z.literal("provider.event"),
        connectionId: z.string().min(1),
        event: ProviderEventSchema,
      })
      .strict(),
    z
      .object({
        type: z.literal("provider.closed"),
        connectionId: z.string().min(1),
        error: z.string().optional(),
      })
      .strict(),
    z
      .object({
        type: z.literal("provider.accounts.login.complete"),
        sessionId: z.string().min(1),
        succeeded: z.boolean(),
      })
      .strict(),
    z.object({ type: z.literal("paseo_frame"), ...frameFields }).strict(),
    z.object({ type: z.literal("paseo_close") }).strict(),
  ],
);

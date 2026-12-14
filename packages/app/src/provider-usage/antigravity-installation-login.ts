import { z } from "zod";
import { ProviderLoginStateSchema } from "@getpaseo/protocol/provider-login";
import {
  InstallationRequestFailed,
  OwnerAccessExpired,
  requestInstallationOwner,
} from "@/execution-installation/client";
import { requestInstallationSettings } from "@/execution-installation/settings";
import type { ClaudeSetupConnectionSchema } from "./claude-setup-login";

const EnvironmentStatusSchema = z.strictObject({
  serverId: z.string(),
  status: z.enum(["ready", "pending", "excluded", "disconnected", "disconnecting"]),
});

// Host-owned sign-in status. Parsed leniently so newer coordinators can add fields.
const ReadSchema = z.object({
  login: ProviderLoginStateSchema,
  connection: z.object({
    signedIn: z.boolean(),
    needsSignIn: z.boolean(),
    identity: z.object({ email: z.string().nullable() }).nullable(),
    environments: z.array(EnvironmentStatusSchema),
  }),
});

/**
 * Resolves the exact managed Antigravity shared binding for `(serverId, providerId)`.
 * Never matches the unlinked default `antigravity` CLI entry.
 */
async function antigravityDefinition(serverId: string, providerId: string) {
  const snapshot = await requestInstallationSettings();
  const definitions = snapshot.settings?.providerDefinitions?.filter(
    (item) =>
      item.providerType === "antigravity" &&
      item.accountSetup?.provider === "generic" &&
      item.accountSetup.baseProviderId === "antigravity" &&
      !item.removed &&
      item.bindings[serverId] === providerId,
  );
  if (!definitions || definitions.length !== 1) {
    throw new Error("Refresh shared account settings before connecting Antigravity.");
  }
  return definitions[0]!;
}

/**
 * Whether this Antigravity account signs in once for the installation through the coordinator.
 * True only for managed installation accounts (`accountSetup: { provider: "generic", baseProviderId: "antigravity" }`).
 * Unlinked default `antigravity` entries keep their machine-local CLI login.
 */
export async function antigravityAccountUsesInstallationSignIn(
  serverId: string,
  providerId: string,
): Promise<boolean> {
  if (providerId === "antigravity") return false;
  const snapshot = await requestInstallationSettings();
  const bound = (snapshot.settings?.providerDefinitions ?? []).filter(
    (item) =>
      item.providerType === "antigravity" &&
      !item.removed &&
      item.bindings[serverId] === providerId,
  );
  if (bound.length === 0) {
    // A brand-new managed account whose settings snapshot has not yet refreshed.
    return providerId.startsWith("antigravity-account-");
  }
  return bound.some(
    (item) =>
      item.accountSetup?.provider === "generic" &&
      item.accountSetup.baseProviderId === "antigravity",
  );
}

/**
 * One Antigravity sign-in for the installation. Whichever environment the owner opens it from,
 * the coordinator signs in once on the Host and projects access-only credentials to Dev.
 */
export async function antigravityInstallationRequest(
  serverId: string,
  providerId: string,
  operation: "read" | "start" | "submit" | "cancel" | "sign-out",
  attempt?: { attemptId: string; code?: string },
): Promise<{
  login: z.infer<typeof ProviderLoginStateSchema>;
  connection: z.infer<typeof ClaudeSetupConnectionSchema> | undefined;
}> {
  const definition = await antigravityDefinition(serverId, providerId);
  const result = await requestInstallationOwner(`antigravity/signin/${operation}`, "", {
    definitionId: definition.id,
    ...attempt,
  });
  if (operation !== "read" && operation !== "sign-out") {
    return { login: ProviderLoginStateSchema.parse(result), connection: undefined };
  }
  const { login, connection } = ReadSchema.parse(result);
  return {
    login,
    connection: {
      connected: connection.signedIn && !connection.needsSignIn,
      environments: connection.environments,
      needsSignIn: connection.needsSignIn,
      ...(connection.identity?.email ? { accountLabel: connection.identity.email } : {}),
    },
  };
}

/**
 * Whether the coordinator exposes Host-owned Antigravity sign-in routes. When enabled, the owner
 * read route refuses an unknown definition with 409; an older or disabled coordinator answers 404.
 */
export async function antigravityInstallationSignInAvailable(): Promise<boolean> {
  try {
    await requestInstallationOwner("antigravity/signin/read", "", {
      definitionId: "availability",
    });
    return false;
  } catch (error) {
    if (error instanceof OwnerAccessExpired) throw error;
    return error instanceof InstallationRequestFailed && error.status === 409;
  }
}

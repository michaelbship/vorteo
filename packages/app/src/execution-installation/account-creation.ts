import type { JsonValue } from "@getpaseo/protocol/agent-types";
import type {
  InstallationSettingsSnapshot,
  InstallationSettingsUpdate,
} from "@getpaseo/protocol/installation-settings";
import type { InstallationProvider } from "@getpaseo/protocol/installation-provider";

type SharedAccountInput =
  | {
      creationId: string;
      provider: "codex" | "claude";
      name: string;
      serverIds: readonly string[];
      /** Claude only. "full" makes the Host keep and refresh a web sign-in for every environment. */
      signIn?: "full";
    }
  | {
      creationId: string;
      provider: "generic";
      baseProviderId: string;
      name: string;
      serverIds: readonly string[];
      options?: Record<string, JsonValue>;
    };
interface SharedAccountPorts {
  read(): Promise<InstallationSettingsSnapshot>;
  save(update: InstallationSettingsUpdate): Promise<InstallationSettingsSnapshot>;
}

function jsonValuesEqual(a: JsonValue | undefined, b: JsonValue | undefined): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined || a === null || b === null) return false;
  if (typeof a !== typeof b) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((value, index) => jsonValuesEqual(value, b[index]))
    );
  }
  if (typeof a === "object" && typeof b === "object") {
    const aKeys = Object.keys(a);
    const bKeys = Object.keys(b);
    if (aKeys.length !== bKeys.length) return false;
    return aKeys.every((key) => Object.hasOwn(b, key) && jsonValuesEqual(a[key], b[key]));
  }
  return false;
}

function existingAccountMismatch(
  existing: InstallationProvider,
  input: SharedAccountInput,
  providerId: string,
): boolean {
  if (input.serverIds.some((serverId) => existing.bindings[serverId] !== providerId)) {
    return true;
  }
  if (input.provider === "generic") {
    return (
      existing.providerType !== input.baseProviderId ||
      existing.accountSetup?.provider !== "generic" ||
      existing.accountSetup.baseProviderId !== input.baseProviderId ||
      existing.accountSetup.creationId !== input.creationId ||
      !jsonValuesEqual(existing.accountSetup.options ?? {}, input.options ?? {})
    );
  }
  return (
    existing.accountSetup?.provider !== input.provider ||
    existing.accountSetup.creationId !== input.creationId ||
    existing.accountSetup.signIn !== input.signIn
  );
}

function buildAccountSetup(input: SharedAccountInput): InstallationProvider["accountSetup"] {
  if (input.provider === "generic") {
    return {
      provider: "generic",
      baseProviderId: input.baseProviderId,
      creationId: input.creationId,
      ...(input.options ? { options: input.options } : {}),
    };
  }
  return {
    provider: input.provider,
    creationId: input.creationId,
    ...(input.signIn ? { signIn: input.signIn } : {}),
  };
}

export async function createSharedAccountDefinition(
  input: SharedAccountInput,
  ports: SharedAccountPorts,
) {
  const snapshot = await ports.read();
  const definitions = snapshot.settings?.providerDefinitions;
  if (!definitions || snapshot.conflicts)
    throw new Error("Resolve shared settings migration before adding an account.");
  const id = `managed/${input.creationId}`;
  const providerType = input.provider === "generic" ? input.baseProviderId : input.provider;
  const providerId = `${providerType}-account-${input.creationId}`;
  const existing = definitions.find((definition) => definition.id === id);
  if (existing) {
    if (existingAccountMismatch(existing, input, providerId))
      throw new Error("This account request already belongs to a different shared binding.");
    return { providerId, name: existing.policy.label ?? input.name };
  }
  const definition: InstallationProvider = {
    id,
    providerType,
    accountSetup: buildAccountSetup(input),
    bindings: Object.fromEntries(input.serverIds.map((serverId) => [serverId, providerId])),
    policy: { label: input.name, enabled: true },
  };
  await ports.save({
    expectedRevision: snapshot.revision,
    settings: { providerDefinitions: [...definitions, definition] },
  });
  return { providerId, name: input.name };
}

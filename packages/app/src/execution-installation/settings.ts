import { useOwnerAccess } from "./owner-access";
import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  InstallationSettingsSnapshotSchema,
  type InstallationSettingsSnapshot,
  type InstallationSettingsUpdate,
} from "@getpaseo/protocol/installation-settings";
import { useFetchQuery } from "@/data/query";
import { pollingInterval } from "@/runtime/polling";
import { readExecutionInstallation } from "./policy";
import { OwnerAccessExpired } from "./client";
import { PrimaryConnectionUnavailableError } from "./primary-connection-error";
import {
  GATEWAY_SETTINGS_READER_HEADERS,
  gatewayDefinitionsPaused,
  supportsManagedGatewaySettings,
} from "@/provider-gateway/managed-gateway-adapter";

/** Another owner saved shared settings first. Read them again before retrying. */
export class InstallationSettingsConflictError extends Error {
  constructor() {
    super("Shared settings changed. Reload and review the current values before saving.");
    this.name = "InstallationSettingsConflictError";
  }
}

export type GatewayAwareInstallationSettings = InstallationSettingsSnapshot & {
  gatewayAccountsSupported?: true;
  /** Saved gateways are paused until the coordinator restarts with a readable definitions file. */
  gatewayDefinitionsPaused?: true;
};

export async function requestInstallationSettings(
  update?: InstallationSettingsUpdate,
): Promise<GatewayAwareInstallationSettings> {
  const response = await fetch(`/api/installation/owner/${update ? "settings" : "settings/read"}`, {
    method: update ? "PATCH" : "POST",
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(10000),
    headers: {
      "Content-Type": "application/json",
      "X-Vorteo-Provider-Removal": "1",
      "X-Vorteo-Project-Policies": "1",
      "X-Vorteo-Primary-Connection": "1",
      "X-Vorteo-Time-Zone": "1",
      "X-Vorteo-Account-Order-Moves": "1",
      // COMPAT(paidUsage): "When a plan runs out" (Settings › Accounts).
      "X-Vorteo-Paid-Usage": "1",
      "X-Vorteo-Automatic-Primary": "1",
      ...GATEWAY_SETTINGS_READER_HEADERS,
    },
    body: JSON.stringify(update ?? {}),
  }).catch((error: unknown) => {
    if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError"))
      throw new Error(
        "Could not confirm the settings operation within 10 seconds. It may have saved. Reload Settings to check before retrying.",
      );
    throw error;
  });
  if (response.status === 401)
    throw new OwnerAccessExpired("Unlock Installation controls in General settings to continue.");
  if (response.status === 409) throw new InstallationSettingsConflictError();
  if (response.status === 400) throw await readRefusal(response);
  if (!response.ok) throw new Error("Unable to access shared installation settings.");
  const snapshot = InstallationSettingsSnapshotSchema.parse(await response.json());
  if (!supportsManagedGatewaySettings(response.headers)) return snapshot;
  return gatewayDefinitionsPaused(response.headers)
    ? { ...snapshot, gatewayAccountsSupported: true, gatewayDefinitionsPaused: true }
    : { ...snapshot, gatewayAccountsSupported: true };
}

async function readRefusal(response: Response): Promise<Error> {
  const body: unknown = await response.json().catch(() => null);
  const read = (key: string) =>
    typeof body === "object" && body !== null ? Reflect.get(body, key) : null;
  const error = read("error");
  const message = typeof error === "string" ? error : "Shared settings refused this change.";
  if (read("reason") === "primary-connection-unavailable")
    return new PrimaryConnectionUnavailableError(message);
  return new Error(message);
}

export function useInstallationSettings(enabled = true) {
  const owner = useOwnerAccess();
  const installation = readExecutionInstallation();
  const queryClient = useQueryClient();
  const installationId = installation?.installationId;
  const query = useFetchQuery({
    queryKey: ["installation-settings", installationId],
    queryFn: () => requestInstallationSettings(),
    enabled: enabled && installation !== null && owner.status === "unlocked",
    refetchInterval: pollingInterval({ activeMs: 5000, idleMs: 60_000 }),
    retry: false,
    dataShape: "value",
    staleTimeMs: 5000,
  });
  const save = useCallback(
    async (update: InstallationSettingsUpdate) => {
      const saved = await requestInstallationSettings(update);
      queryClient.setQueryData(["installation-settings", installationId], saved);
      return saved;
    },
    [queryClient, installationId],
  );
  return { ...query, installation, save };
}

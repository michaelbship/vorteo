import { useCallback, useMemo, useSyncExternalStore } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { SettingsCard, SettingsSection, SettingsSwitch } from "@/components/settings";
import { getIsElectron, isWeb } from "@/constants/platform";
import { useFetchQuery } from "@/data/query";
import { getHostRuntimeStore, useHosts } from "@/runtime/host-runtime";
import {
  disableWebPush,
  enableWebPush,
  readWebPushStatus,
  requestWebPushPermission,
  WebPushError,
  type WebPushStatus,
} from "./browser";

interface PushHost {
  serverId: string;
  label: string;
  publicKey: string;
}

/**
 * The first connected Host that offers browser push to this connection. A browser holds one
 * push subscription per site, so one Host notifies it.
 */
function usePushHost(): PushHost | null {
  const hosts = useHosts();
  const store = getHostRuntimeStore();
  const read = useCallback(() => {
    for (const host of hosts) {
      const publicKey = store.getClient(host.serverId)?.webPushPublicKey();
      if (publicKey) return `${host.serverId}\n${publicKey}`;
    }
    return "";
  }, [hosts, store]);
  const offer = useSyncExternalStore((onChange) => store.subscribeAll(onChange), read, read);
  return useMemo(() => {
    if (!offer) return null;
    const [serverId, publicKey] = offer.split("\n");
    const label = hosts.find((host) => host.serverId === serverId)?.label ?? serverId;
    return { serverId, label, publicKey };
  }, [hosts, offer]);
}

function describe(status: WebPushStatus | undefined, host: PushHost | null): string {
  if (status === "unsupported") return "This browser does not support push notifications.";
  if (status === "needs_install")
    return "On iPhone and iPad, add Vorteo to the Home Screen (iOS 16.4 or later) and open it from there to turn this on.";
  if (status === "blocked")
    return "Notifications are blocked for this site. Allow them in the browser's site settings, then turn this on.";
  if (!host)
    return "Needs a connected Host that supports browser notifications, with this browser signed in using the Host password.";
  // Naming the Host matters: a subscription covers one Host's threads, and the
  // owner may have several. Transport details live in the customizations doc.
  return `Get a notification on this device when a thread on ${host.label} asks you a question, even when Vorteo is closed.`;
}

function describeFailure(error: unknown): string {
  const code = error instanceof WebPushError ? error.code : "";
  if (code === "blocked") return "The browser blocked notifications for this site.";
  if (code === "dismissed") return "The permission prompt was dismissed. Nothing was changed.";
  if (code === "owner_app_only")
    return "The Host accepts this only from the owner's app signed in with the Host password.";
  if (code === "worker_unavailable")
    return "This installation's interface could not load its notification worker. Update the installation, reload and try again.";
  if (code === "endpoint_not_allowed")
    return "The Host does not recognize this browser's push service.";
  return "Could not change browser notifications. Check the connection and try again.";
}

interface Toggle {
  enabled: boolean;
  /** Started inside the tap, before any await. */
  permission: Promise<NotificationPermission> | null;
}

/** Per-device switch for Web Push. Electron and the native apps have their own notifications. */
export function WebPushSection() {
  const host = usePushHost();
  const queryClient = useQueryClient();
  const queryKey = useMemo(() => ["web-push-status", host?.publicKey ?? null], [host?.publicKey]);
  const status = useFetchQuery({
    queryKey,
    queryFn: () => readWebPushStatus(host?.publicKey ?? null),
    enabled: isWeb && !getIsElectron(),
    dataShape: "value",
    // Browser permission can change outside the app, so every mount reads it again.
    staleTimeMs: 0,
  });
  const toggle = useMutation({
    mutationFn: async ({ enabled, permission }: Toggle) => {
      const client = host ? getHostRuntimeStore().getClient(host.serverId) : null;
      if (!enabled) return disableWebPush(client);
      if (!client || !permission) throw new WebPushError("owner_app_only");
      return enableWebPush(client, permission);
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey }),
  });
  const { mutate } = toggle;
  const change = useCallback(
    (enabled: boolean) =>
      mutate({ enabled, permission: enabled ? requestWebPushPermission() : null }),
    [mutate],
  );
  if (!isWeb || getIsElectron()) return null;

  const isOn = status.data === "on";
  const canTurnOn = status.data === "off" && host !== null;
  return (
    <SettingsSection title="Notifications">
      <SettingsCard>
        <SettingsSwitch
          label="Question notifications"
          hint={describe(status.data, host)}
          error={toggle.isError ? describeFailure(toggle.error) : undefined}
          value={isOn}
          onValueChange={change}
          disabled={toggle.isPending || !(isOn || canTurnOn)}
          testID="web-push-switch"
        />
      </SettingsCard>
    </SettingsSection>
  );
}

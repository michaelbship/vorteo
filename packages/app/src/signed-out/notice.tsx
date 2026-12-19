import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useShallow } from "zustand/shallow";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import { requestProfilePicker } from "@/profile-switch/picker-request";
import { ProviderReconnectControl } from "@/provider-usage/reconnect-control";
import { providerUsageQueryKey, useProviderUsage } from "@/provider-usage/use-provider-usage";
import { useHostFeature } from "@/runtime/host-features";
import { useSessionStore } from "@/stores/session-store";
import { accountReading, signedOutMessage } from "./model";

/**
 * Shown above the message box while the thread's account is signed out. The host holds the
 * account's queues, schedules and worker launches meanwhile, so this is the one place the thread
 * says why nothing is moving and how to fix it. It takes the place of its children, the notice
 * the same spot would show, because a signed-out account explains more than a usage limit does.
 */
export function SignedOutNotice({
  serverId,
  agentId,
  queuedCount = 0,
  children = null,
}: {
  serverId: string;
  agentId: string;
  queuedCount?: number;
  children?: ReactNode;
}) {
  const supported = useHostFeature(serverId, "signedOutAccountHold");
  const canSwitch = useHostFeature(serverId, "agentProfileSwitch");
  const { archived, provider, failed } = useSessionStore(
    useShallow((state) => {
      const session = state.sessions?.[serverId];
      const agent = session?.agentDetails?.get?.(agentId) ?? session?.agents?.get?.(agentId);
      return {
        archived: agent?.archivedAt != null,
        provider: agent?.provider,
        failed: agent?.status === "error",
      };
    }),
  );
  const watching = supported && !archived && provider !== undefined;
  // Every thread shares this reading with the usage card, which already keeps it current.
  const { view } = useProviderUsage(serverId, { enabled: watching, pollUsage: watching });
  useRefreshUsageOnFailure(serverId, failed, watching);
  const reading =
    watching && view.kind === "ready"
      ? accountReading(view.payload.providers, provider)
      : undefined;
  // Only the host's own mark says the account is held. A sign-in the usage check refused once
  // also sets `authRecovery`, and nothing is stopped yet then.
  const signedOut = reading?.signedOutSince !== undefined;
  // The dialog lives here so a sign-in that succeeds does not close it by removing the notice.
  const [dialogOpen, setDialogOpen] = useState(false);
  const shown = signedOut || dialogOpen;
  const { entries } = useProvidersSnapshot(serverId, { cwd: null, enabled: shown });
  const switchAccount = useCallback(
    () => requestProfilePicker({ serverId, agentId }),
    [serverId, agentId],
  );
  if (!shown || !reading || !provider) return children;
  const account =
    entries?.find((entry) => entry.provider === provider)?.label ?? reading.displayName;
  return (
    <Alert
      variant="warning"
      size="sm"
      description={signedOutMessage(account, queuedCount)}
      testID="signed-out-notice"
    >
      <ProviderReconnectControl
        usage={reading}
        serverId={serverId}
        name={account}
        providerId={provider}
        open={dialogOpen}
        onOpenChange={setDialogOpen}
      />
      {canSwitch ? (
        <Button variant="outline" onPress={switchAccount} testID="signed-out-switch-account">
          Switch account
        </Button>
      ) : null}
    </Alert>
  );
}

/**
 * Reads usage again the moment the thread's turn fails. A sign-out is first seen as a failed
 * turn, and the host marks the account's reading then, so the notice appears with the failure
 * instead of at the next poll.
 */
function useRefreshUsageOnFailure(serverId: string, failed: boolean, enabled: boolean) {
  const queryClient = useQueryClient();
  const wasFailed = useRef(failed);
  useEffect(() => {
    const before = wasFailed.current;
    wasFailed.current = failed;
    if (enabled && failed && !before)
      void queryClient.invalidateQueries({ queryKey: providerUsageQueryKey(serverId) });
  }, [enabled, failed, queryClient, serverId]);
}

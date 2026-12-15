import { useCallback } from "react";
import { AddCodexAccountButton, AddProviderAccountButton } from "@/provider-usage/add-account";
import type { CreatedCodexAccount } from "@/provider-usage/account-form";
import { snapshotAccounts } from "@/provider-usage/existing-connection";
import { useProviderUsage } from "@/provider-usage/use-provider-usage";
import { ProviderReconnectControl } from "@/provider-usage/reconnect-control";
import { useDaemonConfig } from "@/hooks/use-daemon-config";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import type { SelectFieldDisplay } from "@/components/ui/select-field";

export function ProfileAccountControl({
  serverId,
  providerId,
  display,
  onSelect,
}: {
  serverId: string;
  providerId: string;
  display: SelectFieldDisplay | null;
  onSelect: (providerId: string, display: SelectFieldDisplay) => void;
}) {
  const { config } = useDaemonConfig(serverId);
  const { entries } = useProvidersSnapshot(serverId);
  const baseProviderId = config?.providers[providerId]?.extends ?? providerId;
  const snapshotEntry = entries?.find((entry) => entry.provider === providerId);
  const baseSnapshotEntry =
    entries?.find((entry) => entry.provider === baseProviderId) ?? snapshotEntry;
  const accounts = snapshotAccounts(snapshotEntry) ?? snapshotAccounts(baseSnapshotEntry);
  const isGeneric =
    baseProviderId !== "codex" && baseProviderId !== "claude" && accounts !== undefined;
  const created = useCallback(
    (account: CreatedCodexAccount) => onSelect(account.providerId, { label: account.name }),
    [onSelect],
  );
  return (
    <>
      {isGeneric ? (
        <AddProviderAccountButton
          serverId={serverId}
          baseProviderId={baseProviderId}
          providerLabel={baseSnapshotEntry?.label ?? baseProviderId}
          accounts={accounts}
          onCreated={created}
        />
      ) : (
        <AddCodexAccountButton serverId={serverId} onCreated={created} />
      )}
      <AccountControl
        serverId={serverId}
        providerId={providerId}
        name={display?.label ?? providerId}
      />
    </>
  );
}

function AccountControl({
  serverId,
  providerId,
  name,
}: {
  serverId: string;
  providerId: string;
  name: string;
}) {
  const { view } = useProviderUsage(serverId);
  const usage =
    view.kind === "ready"
      ? view.payload.providers.find((entry) => entry.providerId === providerId)
      : undefined;
  return (
    <ProviderReconnectControl
      key={providerId}
      serverId={serverId}
      providerId={providerId}
      name={name}
      usage={usage}
    />
  );
}

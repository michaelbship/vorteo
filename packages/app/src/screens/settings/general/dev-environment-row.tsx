import type { DevEnvironmentStatus } from "@getpaseo/protocol/dev-environment";
import { useCallback, useEffect, useState } from "react";
import { SettingsCard, SettingsRow } from "@/components/settings";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { DropdownTrigger } from "@/components/ui/dropdown-trigger";
import { useInstallationOwnerClient } from "@/execution-installation/panel";
import { confirmDialog } from "@/utils/confirm-dialog";
import { toErrorMessage } from "@/utils/error-messages";
import { DevMigrationWizard } from "../dev-migration-wizard";

const LABELS = {
  active: "Active (legacy)",
  ignored: "Ignored",
  removing: "Removal pending",
  removed: "Removed",
  converted: "Converted to Worker",
  "not-installed": "Not installed",
};
const ACTION_LABELS = {
  ignore: "Ignore Dev",
  resume: "Resume Dev",
  remove: "Remove permanently…",
  retry: "Retry change",
};
type Action = keyof typeof ACTION_LABELS;
function availableActions(status: DevEnvironmentStatus | null): Action[] {
  if (!status) return [];
  if (status.activationPending || status.state === "removing") return ["retry"];
  if (status.state === "active") return ["ignore", "remove"];
  if (status.state === "ignored") return ["resume", "remove"];
  return [];
}

function devEnvironmentHint(status: DevEnvironmentStatus | null) {
  if (status?.detail) return status.detail;
  switch (status?.state) {
    case "converted":
      return "Retired as a legacy Dev environment and prepared to run as a Worker. All primary conversations live on Home.";
    case "removed":
      return status.recoveryImageId
        ? `Removed. Its local recovery image is ${status.recoveryImageId}.`
        : "Dev has been removed from this installation.";
    case "removing":
      return "Host updates run without Dev. Retry cleanup when the registered Docker engine is available.";
    case "ignored":
      return "Host updates run without Docker. Start the registered container before resuming Dev.";
    default:
      return "Ignore Dev to use Host updates without Docker. You can then quit Docker on this machine.";
  }
}

function useDevEnvironment() {
  const client = useInstallationOwnerClient();
  const [status, setStatus] = useState<DevEnvironmentStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [version, setVersion] = useState(0);
  const refresh = useCallback(() => setVersion((value) => value + 1), []);
  useEffect(() => {
    if (!client) return;
    let current = true;
    async function load() {
      try {
        const next = await client!.devEnvironment();
        if (current) {
          setStatus(next);
          setError(null);
        }
      } catch (cause) {
        if (current) setError(toErrorMessage(cause));
      }
    }
    void load();
    return () => {
      current = false;
    };
  }, [client, version]);
  useEffect(() => {
    if (!status?.activationPending) return;
    const timer = setTimeout(refresh, 5000);
    return () => clearTimeout(timer);
  }, [status?.activationPending, version, refresh]);

  const change = useCallback(
    async (action: Action) => {
      if (!client || !status || busy) return;
      setBusy(true);
      setError(null);
      try {
        if (
          action === "remove" &&
          !(await confirmDialog({
            title: "Permanently remove the Dev environment?",
            message: `This removes ${status.containerName ?? status.environmentId ?? "the managed Dev container"} from this installation. Vorteo keeps its mounted data and saves its writable layer in a local recovery image. If Docker is offline, finish cleanup when it returns.`,
            confirmLabel: "Remove Dev environment",
            destructive: true,
          }))
        )
          return;
        setStatus(
          await client.changeDevEnvironment({
            revision: status.revision,
            action,
            ...(action === "remove" && { confirmRemoval: true as const }),
          }),
        );
      } catch (cause) {
        setError(toErrorMessage(cause));
      } finally {
        setBusy(false);
      }
    },
    [client, status, busy],
  );
  return { status, error, busy, change, refresh, unlocked: Boolean(client) };
}

export function DevEnvironmentRow({ standaloneCard = false }: { standaloneCard?: boolean } = {}) {
  const { status, error, busy, change, refresh, unlocked } = useDevEnvironment();
  const [migrationOpen, setMigrationOpen] = useState(false);
  const openMigration = useCallback(() => setMigrationOpen(true), []);
  const closeMigration = useCallback(() => {
    setMigrationOpen(false);
    refresh();
  }, [refresh]);
  if (!unlocked || (!status && !error) || status?.state === "not-installed") return null;
  const label = status ? LABELS[status.state] : "Unavailable";
  const canMigrate = status?.state === "active" || status?.state === "ignored";
  const row = (
    <SettingsRow
      label="Legacy Dev container"
      hint={devEnvironmentHint(status)}
      error={error}
      testID="settings-dev-environment"
    >
      <DropdownMenu>
        <DropdownTrigger
          accessibilityRole="button"
          accessibilityLabel={`Dev container: ${label}`}
          disabled={busy}
          testID="settings-dev-environment-trigger"
        >
          {label}
        </DropdownTrigger>
        <DropdownMenuContent side="bottom" align="end">
          {canMigrate ? (
            <DropdownMenuItem onSelect={openMigration} testID="settings-dev-environment-migrate">
              Migrate to Workers…
            </DropdownMenuItem>
          ) : null}
          {availableActions(status).map((action) => (
            <DevAction key={action} action={action} change={change} />
          ))}
          <DropdownMenuItem onSelect={refresh}>Refresh status</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </SettingsRow>
  );
  return (
    <>
      {standaloneCard ? (
        <SettingsCard testID="settings-legacy-dev-migration-card">{row}</SettingsCard>
      ) : (
        row
      )}
      <DevMigrationWizard visible={migrationOpen} onClose={closeMigration} />
    </>
  );
}

function DevAction({
  action,
  change,
}: {
  action: Action;
  change: (action: Action) => Promise<void>;
}) {
  const select = useCallback(() => void change(action), [action, change]);
  return (
    <DropdownMenuItem
      onSelect={select}
      destructive={action === "remove"}
      testID={`settings-dev-environment-${action}`}
    >
      {ACTION_LABELS[action]}
    </DropdownMenuItem>
  );
}

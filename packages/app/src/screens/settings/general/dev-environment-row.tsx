import type { DevEnvironmentStatus } from "@getpaseo/protocol/dev-environment";
import { useCallback, useEffect, useState } from "react";
import { SettingsCard, SettingsRow } from "@/components/settings";
import { Button } from "@/components/ui/button";
import { useInstallationOwnerClient } from "@/execution-installation/panel";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { toErrorMessage } from "@/utils/error-messages";
import { retiredDevEnvironmentId } from "../dev-migration-model";
import { DevMigrationWizard } from "../dev-migration-wizard";

function useDevEnvironment() {
  const client = useInstallationOwnerClient();
  const [status, setStatus] = useState<DevEnvironmentStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const refresh = useCallback(() => setVersion((value) => value + 1), []);
  useEffect(() => {
    if (!client) return;
    let current = true;
    async function load() {
      try {
        const next = await client!.devEnvironment();
        const retiredId = retiredDevEnvironmentId(next);
        if (retiredId) {
          void getHostRuntimeStore()
            .retireExecutionEnvironment(retiredId)
            .catch(() => undefined);
        }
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

  return { status, error, refresh, unlocked: Boolean(client) };
}

export function DevEnvironmentRow() {
  const { status, error, refresh, unlocked } = useDevEnvironment();
  const [migrationOpen, setMigrationOpen] = useState(false);
  const openMigration = useCallback(() => setMigrationOpen(true), []);
  const closeMigration = useCallback(() => {
    setMigrationOpen(false);
    refresh();
  }, [refresh]);
  if (
    !unlocked ||
    (!status && !error) ||
    (status && ["not-installed", "removed", "converted"].includes(status.state))
  )
    return null;
  const removing = status?.state === "removing";
  return (
    <SettingsCard testID="settings-legacy-dev-migration-card">
      <SettingsRow
        label="Migrate legacy Dev container"
        hint={
          removing
            ? "Removal is pending. Retry cleanup when Docker is available."
            : "Move conversations to Home and delete the legacy container with a recovery image."
        }
        error={error}
        testID="settings-dev-environment"
      >
        {!status && <Button onPress={refresh}>Refresh status</Button>}
        {status && (
          <Button
            disabled={status.activationPending && !removing}
            onPress={openMigration}
            testID="settings-migrate-dev-btn"
          >
            {removing ? "Review cleanup…" : "Migrate & retire…"}
          </Button>
        )}
      </SettingsRow>
      <DevMigrationWizard visible={migrationOpen} onClose={closeMigration} />
    </SettingsCard>
  );
}

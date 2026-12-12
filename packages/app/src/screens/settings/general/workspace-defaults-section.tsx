import { useCallback, useState } from "react";
import { SettingsCard, SettingsSection, SettingsSelect } from "@/components/settings";
import { useAppSettings } from "@/hooks/use-settings";
import type { WorkspaceDefaults } from "@/hooks/use-settings/storage";
import { useHosts } from "@/runtime/host-runtime";
import { readExecutionInstallation } from "@/execution-installation/policy";
import { isConnectionError, toErrorMessage } from "@/utils/error-messages";
import { useReportActionError } from "@/hooks/use-action-error";
import { useFormPreferences } from "@/hooks/use-form-preferences";
import type { NewThreadProvider } from "@/create-agent-preferences/preferences";

const NEW_THREAD_PROVIDER_OPTIONS: { value: NewThreadProvider; label: string }[] = [
  { value: "overall", label: "Last used overall" },
  { value: "subscription", label: "Last used subscription" },
];

export function WorkspaceDefaultsSection() {
  const { settings, updateSettings } = useAppSettings();
  const defaults = settings.workspaceDefaults;
  const hosts = useHosts();
  const installation = readExecutionInstallation();
  const environments = installation
    ? installation.environments.map((environment) => ({
        value: environment.serverId,
        label: environment.kind === "host" ? "Host" : "Dev container",
      }))
    : hosts.map((host) => ({ value: host.serverId, label: host.label }));
  const [pending, setPending] = useState(false);
  // A refused save shows in the section header, next to the choices, rather than a toast.
  const [problem, setProblem] = useState<string | null>(null);
  const reportActionError = useReportActionError();
  const save = useCallback(
    async (change: Partial<WorkspaceDefaults>) => {
      setPending(true);
      setProblem(null);
      try {
        await updateSettings((current) => ({
          workspaceDefaults: { ...current.workspaceDefaults, ...change },
        }));
        setPending(false);
      } catch (error) {
        const connectionLost = isConnectionError(error);
        if (connectionLost) reportActionError(error);
        else setProblem(toErrorMessage(error));
        setPending(false);
      }
    },
    [updateSettings, reportActionError],
  );
  const changeEnvironment = useCallback(
    (value: string) => void save({ environment: value || null }),
    [save],
  );
  // No default account: a new thread follows the account order and "New threads open on"
  // (Michael, 11 December, b5d1f3a7). A stored one stays untouched for older builds;
  // KNOWN-LIMITATION(workspace-default-account-ignored) is at the draft's read in agent-controls.
  // No default profile per account either (Michael, 11 December, 886d0ec6): an account starts on
  // the library's default profile, or the first that fits. Stored ones stay untouched;
  // KNOWN-LIMITATION(account-default-profiles-ignored) is at providerDefaultProfile in agent-controls.
  const { preferences, updatePreferences } = useFormPreferences();
  const changeNewThreadProvider = useCallback(
    (newThreadProvider: NewThreadProvider) => {
      setProblem(null);
      updatePreferences((current) => ({ ...current, newThreadProvider })).catch((error) =>
        setProblem(toErrorMessage(error)),
      );
    },
    [updatePreferences],
  );
  return (
    <SettingsSection
      title="New workspace"
      status={problem}
      info="Choose the environment for new workspaces. Explicit workspace selections take precedence."
    >
      <SettingsCard>
        <SettingsSelect
          label="Default environment"
          value={defaults.environment ?? ""}
          options={[{ value: "", label: "Automatic" }, ...environments]}
          onValueChange={changeEnvironment}
          disabled={pending}
        />
        <SettingsSelect
          label="New threads open on"
          hint="A model gateway is paid per use. Choose Last used subscription to skip it when opening new threads."
          value={preferences.newThreadProvider ?? "overall"}
          options={NEW_THREAD_PROVIDER_OPTIONS}
          onValueChange={changeNewThreadProvider}
        />
      </SettingsCard>
    </SettingsSection>
  );
}

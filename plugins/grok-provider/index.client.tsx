import { useCallback, useState } from "react";
import { useSettings, type PluginClientContext, type SettingsState } from "@getpaseo/plugin/client";
import {
  Loading,
  SettingsAction,
  SettingsCard,
  SettingsInput,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
} from "@getpaseo/plugin/client/ui";
import { grokSearchSettings, type SearchSettings } from "./shared/settings.js";

const models = [
  { label: "Grok 4.5", value: "grok-4.5" },
  { label: "Grok 4.6", value: "grok-4.6" },
];
const efforts = [
  { label: "Low", value: "low" },
  { label: "Medium", value: "medium" },
  { label: "High", value: "high" },
] as const;

type Ready = Extract<SettingsState<typeof grokSearchSettings.schema>, { status: "ready" }>;

function Timeout({ settings }: { settings: Ready }) {
  const initial = String(settings.values.timeoutMs / 1000);
  const [seconds, setSeconds] = useState(initial);
  const timeoutMs = Math.round(Number(seconds) * 1000);
  const valid =
    /^\d+(\.\d{1,3})?$/.test(seconds.trim()) && timeoutMs >= 1000 && timeoutMs <= 120000;
  const changed = timeoutMs !== settings.values.timeoutMs;
  const save = useCallback(() => {
    if (valid && changed) void settings.save({ ...settings.values, timeoutMs }, settings.revision);
  }, [settings, timeoutMs, valid, changed]);
  return (
    <SettingsCard>
      <SettingsInput
        label="Timeout (seconds)"
        hint="Stop a search after 1 to 120 seconds."
        initialValue={initial}
        onChangeText={setSeconds}
        disabled={settings.saving}
        error={valid ? null : "Enter 1 to 120 seconds with up to three decimal places."}
      />
      {changed && valid ? (
        <SettingsAction
          label="Save timeout"
          actionLabel="Save"
          disabled={settings.saving}
          onPress={save}
        />
      ) : null}
    </SettingsCard>
  );
}

function XSearchSettings() {
  const settings = useSettings(grokSearchSettings);
  if (settings.status === "loading") return <Loading />;
  if (settings.status !== "ready") {
    return (
      <SettingsSection title="X search">
        <SettingsCard>
          <SettingsAction
            label="Couldn’t load search settings"
            error={settings.saveError ?? settings.error}
            actionLabel="Reload"
            disabled={settings.saving}
            onPress={settings.reload}
          />
          {settings.status === "invalid" ? (
            <SettingsAction
              label="Restore default search settings"
              actionLabel={settings.saving ? "Resetting…" : "Reset"}
              disabled={settings.saving}
              onPress={settings.reset}
            />
          ) : null}
        </SettingsCard>
      </SettingsSection>
    );
  }
  return <SearchControls settings={settings} />;
}

function useSaveField<Key extends keyof SearchSettings>(settings: Ready, key: Key) {
  return useCallback(
    (value: SearchSettings[Key]) => {
      void settings.save({ ...settings.values, [key]: value }, settings.revision);
    },
    [settings, key],
  );
}

function SearchControls({ settings }: { settings: Ready }) {
  const { values, saving } = settings;
  const setEnabled = useSaveField(settings, "enabled");
  const setModel = useSaveField(settings, "model");
  const setEffort = useSaveField(settings, "reasoningEffort");
  const setIncludeWeb = useSaveField(settings, "includeWeb");
  return (
    <SettingsSection title="X search">
      <SettingsCard>
        <SettingsSwitch
          label="Enable X search for other models"
          hint="Other models can use Grok on this host to find public posts. Enabling takes effect when a thread opens."
          value={values.enabled}
          disabled={saving}
          onValueChange={setEnabled}
        />
        <SettingsSelect
          label="Search model"
          options={models}
          value={values.model}
          disabled={saving}
          onValueChange={setModel}
        />
        <SettingsSelect
          label="Reasoning effort"
          options={efforts}
          value={values.reasoningEffort}
          disabled={saving}
          onValueChange={setEffort}
        />
        <SettingsSwitch
          label="Include web search"
          hint="When off, Grok searches the web only if the agent requests it."
          value={values.includeWeb}
          disabled={saving}
          onValueChange={setIncludeWeb}
        />
      </SettingsCard>
      <Timeout key={values.timeoutMs} settings={settings} />
      {saving ? <SettingsRow label="Saving…" /> : null}
      {settings.saveError ? (
        <SettingsAction
          label="Couldn’t save search settings"
          error={settings.saveError}
          actionLabel="Reload"
          disabled={saving}
          onPress={settings.reload}
        />
      ) : null}
    </SettingsSection>
  );
}

export default function contribute(client: PluginClientContext) {
  return client.addSettingsScreen({
    id: "x-search",
    title: "X search",
    icon: "Search",
    Component: XSearchSettings,
  });
}

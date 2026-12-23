import { useCallback, useEffect, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { resolveProviderType } from "@getpaseo/protocol/provider-preferences";
import type { AgentModelDefinition, ProviderSnapshotEntry } from "@getpaseo/protocol/agent-types";
import type { ProviderCliUpdate } from "@getpaseo/protocol/messages";
import { useHosts, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { useDaemonConfig } from "@/hooks/use-daemon-config";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import { useMaintenanceTask } from "@/execution-installation/use-maintenance-task";
import { buildCliUpgradePrompt } from "@/provider-selection/cli-upgrade-prompt";
import storage from "@/storage/app-storage";
import { settingsStyles } from "@/styles/settings";
import { Button } from "@/components/ui/button";
import {
  acknowledgedReleaseModelIds,
  formatReleaseNoticeTitle,
  newModelIds,
  releaseModels,
  shouldSurfaceHarnessNotice,
} from "./model-upgrades";
import { ModelUpgradeReview } from "./model-upgrade-review";

const HOUR = 3600000;
const lastCheck = new Map<string, number>();

export function ModelReleaseNotices() {
  const hosts = useHosts();
  return (
    <>
      {hosts.map((host) => (
        <HostCatalog key={host.serverId} serverId={host.serverId} label={host.label} />
      ))}
    </>
  );
}

function HostCatalog({ serverId, label }: { serverId: string; label: string }) {
  const connected = useHostRuntimeIsConnected(serverId);
  const { config } = useDaemonConfig(serverId);
  const { entries, refresh, supportsSnapshot } = useProvidersSnapshot(serverId, { cwd: null });
  const groups = useMemo(() => {
    const grouped = new Map<string, ProviderSnapshotEntry[]>();
    if (!config || !connected) return grouped;
    for (const entry of entries ?? []) {
      if (!entry.enabled || entry.status !== "ready") continue;
      const provider = resolveProviderType(entry.provider, config.providers);
      const accounts = grouped.get(provider) ?? [];
      accounts.push(entry);
      grouped.set(provider, accounts);
    }
    return grouped;
  }, [entries, config, connected]);

  useEffect(() => {
    if (!connected || !supportsSnapshot || !entries?.length) return;
    const check = () => {
      const now = Date.now();
      const due = entries.filter(
        (entry) =>
          entry.enabled &&
          entry.status !== "loading" &&
          now -
            Math.max(
              Date.parse(entry.fetchedAt ?? "") || 0,
              lastCheck.get(serverId + "/" + entry.provider) ?? 0,
            ) >=
            HOUR,
      );
      if (!due.length) return;
      for (const entry of due) lastCheck.set(serverId + "/" + entry.provider, now);
      void refresh(due.map((entry) => entry.provider)).catch(() => {
        // Keep prior observations. The next check retries failed providers.
      });
    };
    check();
    const timer = setInterval(check, 60000);
    return () => clearInterval(timer);
  }, [entries, refresh, connected, supportsSnapshot, serverId]);

  return (
    <>
      {[...groups].map(([provider, accounts]) => {
        const group = config?.sharedProviderPreferences?.providers[provider];
        const models = releaseModels(accounts);
        const harnessUpdate = accounts.find((entry) =>
          shouldSurfaceHarnessNotice(entry.cliUpdate),
        )?.cliUpdate;
        return (
          <ProviderNotices
            key={provider}
            serverId={serverId}
            label={label}
            provider={provider}
            models={models}
            harnessUpdate={harnessUpdate}
            configured={(group?.workflows ?? []).map(
              (profile) => profile.model ?? group?.defaults.model,
            )}
          />
        );
      })}
    </>
  );
}

function ProviderNotices({
  serverId,
  label,
  provider,
  models,
  harnessUpdate,
  configured,
}: {
  serverId: string;
  label: string;
  provider: string;
  models: AgentModelDefinition[];
  harnessUpdate?: ProviderCliUpdate;
  configured: (string | undefined)[];
}) {
  return (
    <>
      {harnessUpdate ? (
        <HarnessUpdateNotice
          serverId={serverId}
          label={label}
          provider={provider}
          update={harnessUpdate}
        />
      ) : null}
      {models.length ? (
        <ReleaseNotice
          serverId={serverId}
          label={label}
          provider={provider}
          models={models}
          configured={configured}
        />
      ) : null}
    </>
  );
}

function HarnessUpdateNotice({
  serverId,
  label,
  provider,
  update,
}: {
  serverId: string;
  label: string;
  provider: string;
  update: ProviderCliUpdate;
}) {
  const key = "harness-updates.v1/" + serverId + "/" + provider;
  const targetVersion =
    update.latestVersion ?? update.affectedModels[0]?.minimumVersion ?? update.installedVersion;
  const [dismissedVersion, setDismissedVersion] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const prepareTask = useMaintenanceTask();

  useEffect(() => {
    let active = true;
    void storage
      .getItem(key)
      .then((value) => {
        if (!active) return;
        setDismissedVersion(value);
        setLoaded(true);
        return;
      })
      .catch(() => {
        if (active) setLoaded(true);
      });
    return () => {
      active = false;
    };
  }, [key]);

  const upgrade = useCallback(() => {
    prepareTask(buildCliUpgradePrompt(update, label), { inActiveProject: true });
  }, [prepareTask, update, label]);

  const dismiss = useCallback(() => {
    setDismissedVersion(targetVersion);
    void storage.setItem(key, targetVersion).catch(() => setDismissedVersion(dismissedVersion));
  }, [dismissedVersion, key, targetVersion]);

  if (!loaded || dismissedVersion === targetVersion) return null;

  const title = update.latestVersion
    ? `${update.cli} ${update.latestVersion}`
    : `Update ${update.cli}`;
  const hint = update.latestVersion
    ? `${update.installedVersion} → ${update.latestVersion} on ${label}`
    : `Update available on ${label}`;

  return (
    <View style={styles.notice} testID={`harness-update-notice-${provider}`}>
      <View>
        <Text style={settingsStyles.rowTitle} numberOfLines={2}>
          {title}
        </Text>
        <Text style={settingsStyles.rowHint} numberOfLines={1}>
          {hint}
        </Text>
      </View>
      <View style={styles.actions}>
        <Button size="sm" variant="outline" onPress={upgrade}>
          Upgrade
        </Button>
        <Button size="sm" variant="ghost" onPress={dismiss}>
          Dismiss
        </Button>
      </View>
    </View>
  );
}

function ReleaseNotice({
  serverId,
  label,
  provider,
  models,
  configured,
}: {
  serverId: string;
  label: string;
  provider: string;
  models: AgentModelDefinition[];
  configured: (string | undefined)[];
}) {
  const key = "model-releases.v1/" + serverId + "/" + provider;
  const [known, setKnown] = useState<string[] | null>(null);
  const [review, setReview] = useState(false);
  const catalog = JSON.stringify(models.map((model) => model.id).sort());
  const saved = JSON.stringify(configured);
  useEffect(() => {
    let active = true;
    void storage
      .getItem(key)
      .then(async (value) => {
        if (!active) return;
        if (value) {
          const ids: unknown = JSON.parse(value);
          if (Array.isArray(ids)) setKnown(ids);
          return;
        }
        const ids: string[] = JSON.parse(catalog);
        const candidates = newModelIds(undefined, ids, JSON.parse(saved));
        const baseline = ids.filter((id) => !candidates.includes(id));
        await storage.setItem(key, JSON.stringify(baseline));
        if (active) setKnown(baseline);
        return;
      })
      .catch(() => {
        /* Storage may be disabled. Settings still offers a manual review. */
      });
    return () => {
      active = false;
    };
  }, [key, catalog, saved]);
  const additions = models.filter((model) => known && !known.includes(model.id));
  const openReview = useCallback(() => setReview(true), []);
  const closeReview = useCallback(() => setReview(false), []);
  const dismiss = useCallback(() => {
    const ids = [...new Set([...(known ?? []), ...additions.map((model) => model.id)])];
    setKnown(ids);
    void storage.setItem(key, JSON.stringify(ids)).catch(() => setKnown(known));
  }, [known, key, additions]);
  const acknowledgeModel = useCallback(
    (modelId: string) => {
      const acknowledged = acknowledgedReleaseModelIds(modelId, additions);
      const ids = [...new Set([...(known ?? []), ...acknowledged])];
      setKnown(ids);
      void storage.setItem(key, JSON.stringify(ids)).catch(() => setKnown(known));
    },
    [known, key, additions],
  );
  const additionIds = useMemo(() => additions.map((model) => model.id), [additions]);
  const noticeTitle = useMemo(() => formatReleaseNoticeTitle(additions), [additions]);
  if (!additions.length && !review) return null;
  return (
    <View style={styles.notice}>
      {additions.length ? (
        <>
          <View>
            <Text style={settingsStyles.rowTitle} numberOfLines={2}>
              {noticeTitle}
            </Text>
            <Text style={settingsStyles.rowHint} numberOfLines={1}>
              Available on {label}
            </Text>
          </View>
          <View style={styles.actions}>
            <Button size="sm" variant="outline" onPress={openReview}>
              Review
            </Button>
            <Button size="sm" variant="ghost" onPress={dismiss}>
              Dismiss
            </Button>
          </View>
        </>
      ) : null}
      {review ? (
        <ModelUpgradeReview
          serverId={serverId}
          provider={provider}
          initialModel={additions[0]?.id}
          newModelIds={additionIds}
          onApplied={acknowledgeModel}
          onDismissModel={acknowledgeModel}
          remainingNoticeCount={additions.length}
          onClose={closeReview}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  notice: {
    gap: theme.spacing[1],
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
  },
  actions: { flexDirection: "row", alignItems: "center", gap: theme.spacing[2] },
}));

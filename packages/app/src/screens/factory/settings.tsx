import { useIsFocused } from "expo-router/react-navigation";
import { useCallback } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import { PageLayout } from "@/components/page-layout";
import { Button } from "@/components/ui/button";
import { SettingsCard, SettingsRow, SettingsSection } from "@/components/settings";
import { useProjectFactory } from "@/components/sidebar/factory-instructions";
import type { ProjectFactoryState } from "@/components/sidebar/factory-state";
import { useDirectoryDemand } from "@/hooks/use-directory-demand";
import { PLUGIN_SURFACE_MESSAGES } from "@/plugins/surface-contribution";
import { useHostFeature } from "@/runtime/host-features";
import { useFactoryPlugin } from "./availability";
import { useIsLeanFactory, useLeanConfig, useLeanFactoryReads } from "./lean/lean-factory-queries";
import { BuilderCapacity } from "./lean/builder-capacity";
import { FactoryPolicyEditor } from "./lean/policy-editor";
import { LeanReadError } from "./lean/lean-overview";
import { FactoryModelsAndRoles } from "./overview-controls";
import { useProjectNames } from "./overview-sources";
import type { FactoryInvoke } from "./queue";

/**
 * One live Factory's settings: where its home is, the models for each issue stage and where
 * issue agents run, each role, and the role assignments. Each control saves on its own and the
 * daemon's owner-only lock applies to every write.
 */
export function FactorySettings({ serverId, projectId }: { serverId: string; projectId: string }) {
  const { t } = useTranslation();
  const focused = useIsFocused();
  useDirectoryDemand(focused ? serverId : null);
  const { plugin, availability } = useFactoryPlugin(serverId);
  const factory = useProjectFactory(serverId, projectId, focused);
  const name = useProjectNames()(serverId, projectId);
  const reload = useCallback(() => {
    void factory.refetch();
  }, [factory]);
  const state = factory.data;
  return (
    <PageLayout
      title={
        name
          ? t("projectFactory.settings.title", { project: name })
          : t("projectFactory.settings.titleFallback")
      }
      testID="factory-settings"
    >
      {factory.error ? (
        <View>
          <Text style={styles.text} accessibilityRole="alert">
            {factory.error.message}
          </Text>
          <Button onPress={reload} disabled={factory.isFetching}>
            {t("common.actions.retry")}
          </Button>
        </View>
      ) : null}
      {availability === "offline" && !state ? (
        <Text style={styles.text}>{PLUGIN_SURFACE_MESSAGES.offline}</Text>
      ) : null}
      {availability === "unavailable" ? (
        <Text style={styles.text}>{t("projectFactory.states.unavailable")}</Text>
      ) : null}
      {!state && !factory.error && availability !== "offline" && availability !== "unavailable" ? (
        <Text style={styles.text}>{t("projectFactory.loading")}</Text>
      ) : null}
      {state?.state === "off" ? (
        <Text style={styles.text}>{t("projectFactory.states.off")}</Text>
      ) : null}
      {state && state.state !== "off" ? (
        <FactorySettingsContent
          serverId={serverId}
          projectId={projectId}
          invoke={plugin?.invoke}
          active={focused}
          state={state}
        />
      ) : null}
    </PageLayout>
  );
}

function FactorySettingsContent({
  state,
  ...scope
}: Parameters<typeof LeanFactorySettings>[0] & {
  state: ProjectFactoryState;
}) {
  const lean = useIsLeanFactory(scope.serverId, state.mode);

  return (
    <>
      <FactoryModelsAndRoles serverId={scope.serverId} projectId={scope.projectId} state={state} />
      {lean ? (
        <LeanFactorySettings key={JSON.stringify([scope.serverId, scope.projectId])} {...scope} />
      ) : null}
    </>
  );
}

function LeanFactorySettings({
  serverId,
  projectId,
  invoke,
  active,
}: {
  serverId: string;
  projectId: string;
  invoke: FactoryInvoke | undefined;
  active: boolean;
}) {
  const { t } = useTranslation();
  const canRead = useHostFeature(serverId, "factoryLeanSetup");
  const { view } = useLeanFactoryReads({
    serverId,
    projectId,
    invoke,
    enabled: active,
    polling: active,
  });
  const policy = useLeanConfig({
    serverId,
    projectId,
    invoke,
    enabled: active && canRead,
  });
  return (
    <SettingsSection title={t("projectFactory.lean.policy")}>
      {view.error ? <LeanReadError message={view.error.message} retry={view.refetch} /> : null}
      {view.data ? (
        <BuilderCapacity serverId={serverId} projectId={projectId} view={view.data} />
      ) : null}
      {policy.error ? (
        <LeanReadError message={policy.error.message} retry={policy.refetch} />
      ) : null}
      {!policy.error || policy.data ? (
        <SettingsCard>
          <SettingsRow
            label=".github/vorteo-factory.json"
            hint={policy.data?.repository ?? t("projectFactory.lean.policyHint")}
          />
          {policy.data ? (
            <FactoryPolicyEditor
              readFailed={Boolean(policy.error)}
              presence={view.data?.machines}
              serverId={serverId}
              projectId={projectId}
              policy={policy.data}
            />
          ) : null}
          {policy.data?.defaultBranch ? (
            <SettingsRow
              label={t("projectFactory.lean.defaultBranch")}
              hint={policy.data.defaultBranch}
            />
          ) : null}
          {policy.data?.activationBlock ? (
            <SettingsRow label={policy.data.activationBlock} />
          ) : null}
          {policy.data?.effective.sectionErrors.map((error) => (
            <SettingsRow key={error.path} label={error.path} hint={error.error} />
          ))}
        </SettingsCard>
      ) : null}
    </SettingsSection>
  );
}

const styles = StyleSheet.create((theme) => ({
  text: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.base },
}));

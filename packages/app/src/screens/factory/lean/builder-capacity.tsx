import { useCallback, useState } from "react";
import { Text, View } from "react-native";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import { z } from "zod";
import {
  factoryLeanLocalSet,
  type FactoryLeanView,
} from "../../../../../../plugins/factory/shared/lean";
import { SettingsCard, SettingsRow } from "@/components/settings";
import { OwnerUnlockDialog } from "@/components/settings/owner-lock";
import { Button } from "@/components/ui/button";
import { FormTextInput } from "@/components/ui/form-field";
import { isWeb } from "@/constants/platform";
import { requestInstallationOwner } from "@/execution-installation/client";
import { useOwnerAccess } from "@/execution-installation/owner-access";
import {
  installationHostServerId,
  readExecutionInstallation,
} from "@/execution-installation/policy";

export function BuilderCapacity({
  serverId,
  projectId,
  view,
}: {
  serverId: string;
  projectId: string;
  view: Pick<FactoryLeanView, "machines" | "localRunnerLimit">;
}) {
  const { t } = useTranslation();
  const local = view.machines.find(
    (machine) => machine.installation === serverId + "/" + projectId,
  );
  const limit = view.localRunnerLimit;
  const access = useOwnerAccess();
  const client = useQueryClient();
  const [draft, setDraft] = useState<string | null>(null);
  const [unlock, setUnlock] = useState(false);
  const closeUnlock = useCallback(() => setUnlock(false), []);
  const openUnlock = useCallback(() => setUnlock(true), []);
  const canEdit =
    limit !== undefined &&
    isWeb &&
    installationHostServerId(readExecutionInstallation()) === serverId;
  const count = Number(draft);
  const change = useMutation({
    mutationFn: async (runners: number) => {
      if (!canEdit || access.status !== "unlocked") throw new Error(t("factorySetup.unlockOwner"));
      const input = factoryLeanLocalSet.input.parse({ projectId, runners });
      return z.object({ output: factoryLeanLocalSet.output }).parse(
        await requestInstallationOwner("factory/lean", "", {
          method: factoryLeanLocalSet.name,
          input,
        }),
      ).output;
    },
    onSuccess: ({ runners }) => {
      const queryKey = ["factoryLeanView", serverId, projectId];
      client.setQueryData<FactoryLeanView>(
        queryKey,
        (old) => old && { ...old, localRunnerLimit: runners },
      );
      setDraft(null);
      void client.invalidateQueries({ queryKey });
    },
  });
  const save = useCallback(() => change.mutate(count), [change, count]);
  return (
    <SettingsCard>
      <SettingsRow
        label={t("projectFactory.lean.capacity")}
        hint={
          canEdit
            ? t("projectFactory.lean.capacityHint")
            : t("projectFactory.lean.capacityReadOnly")
        }
      >
        {canEdit ? (
          <View style={styles.controls}>
            <FormTextInput
              accessibilityLabel={t("projectFactory.lean.capacity")}
              initialValue={String(limit)}
              resetKey={limit}
              onChangeText={setDraft}
              keyboardType="number-pad"
              editable={!change.isPending}
              style={styles.input}
            />
            {access.status === "unlocked" ? (
              <Button
                onPress={save}
                disabled={
                  change.isPending ||
                  !draft ||
                  !/^\d+$/.test(draft) ||
                  count < 1 ||
                  count > 32 ||
                  count === limit
                }
              >
                {t(change.isPending ? "projectFactory.saving" : "common.actions.save")}
              </Button>
            ) : (
              <Button variant="outline" onPress={openUnlock}>
                {t("projectFactory.lean.privateFollowUps.unlock")}
              </Button>
            )}
          </View>
        ) : (
          <Text style={styles.text}>{limit ?? local?.runnersMax ?? "—"}</Text>
        )}
      </SettingsRow>
      {change.error ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {change.error.message}
        </Text>
      ) : null}
      <OwnerUnlockDialog visible={unlock} onClose={closeUnlock} />
    </SettingsCard>
  );
}

const styles = StyleSheet.create((theme) => ({
  controls: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  input: { width: 72 },
  text: { color: theme.colors.foreground },
  error: { color: theme.colors.statusDanger },
}));

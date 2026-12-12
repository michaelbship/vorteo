import { useCallback, useState } from "react";
import { Text, View } from "react-native";
import { useMutation } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { FormTextInput } from "@/components/ui/form-field";
import { OwnerUnlockDialog } from "@/components/settings/owner-lock";
import { useOwnerAccess } from "@/execution-installation/owner-access";
import { requestInstallationOwner } from "@/execution-installation/client";
import {
  installationHostServerId,
  readExecutionInstallation,
} from "@/execution-installation/policy";
import { isWeb } from "@/constants/platform";
import { openExternalUrl } from "@/utils/open-external-url";
import {
  FACTORY_CONFIG_PATH,
  FactoryConfigV1Schema,
  factoryLeanConfigRead,
  factoryLeanConfigPropose,
} from "../../../../../../plugins/factory/shared/lean";

type Policy = ReturnType<typeof factoryLeanConfigRead.output.parse>;

export function FactoryPolicyEditor({
  serverId,
  projectId,
  policy,
}: {
  serverId: string;
  projectId: string;
  policy: Policy;
}) {
  const { t } = useTranslation();
  const access = useOwnerAccess();
  const [unlock, setUnlock] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);
  const original = policy.file;
  const localOwner = isWeb && installationHostServerId(readExecutionInstallation()) === serverId;
  const closeUnlock = useCallback(() => setUnlock(false), []);
  const openUnlock = useCallback(() => setUnlock(true), []);
  const edit = useCallback(() => setDraft(original), [original]);
  const save = useMutation({
    mutationFn: async (content: string) => {
      if (
        !policy.commit ||
        !policy.defaultBranch ||
        !policy.repository ||
        !localOwner ||
        access.status !== "unlocked"
      )
        throw new Error(t("factorySetup.unlockOwner"));
      FactoryConfigV1Schema.parse(JSON.parse(content));
      const { output } = z.object({ output: factoryLeanConfigPropose.output }).parse(
        await requestInstallationOwner("factory/lean", "", {
          method: factoryLeanConfigPropose.name,
          input: {
            projectId,
            repository: policy.repository,
            defaultBranch: policy.defaultBranch,
            baseCommit: policy.commit,
            content,
          },
        }),
      );
      if ("refused" in output) throw new Error(output.refused);
      return output;
    },
  });
  const cancel = useCallback(() => {
    setDraft(null);
    save.reset();
  }, [save]);
  const propose = useCallback(() => {
    if (draft !== null) save.mutate(draft);
  }, [draft, save]);
  const review = useCallback(() => {
    if (save.data) void openExternalUrl(save.data.url);
  }, [save.data]);
  const github = useCallback(() => {
    if (policy.repository && policy.defaultBranch)
      void openExternalUrl(
        `https://github.com/${policy.repository}/edit/${encodeURIComponent(
          policy.defaultBranch,
        )}/${FACTORY_CONFIG_PATH}`,
      );
  }, [policy.repository, policy.defaultBranch]);
  if (!policy.repository || !policy.defaultBranch || original === null) return null;
  if (!localOwner || policy.proposalMode !== "app")
    return (
      <Button variant="outline" onPress={github}>
        {t("factorySetup.openGitHubEditor")}
      </Button>
    );
  return (
    <View style={styles.editor}>
      {draft === null ? (
        <Button onPress={edit} variant="outline">
          {t("projectFactory.lean.editPolicy")}
        </Button>
      ) : (
        <>
          <Text style={styles.text}>
            {t("projectFactory.lean.policyScope", {
              branch: policy.defaultBranch,
            })}
          </Text>
          <FormTextInput
            initialValue={original}
            onChangeText={setDraft}
            multiline
            autoCapitalize="none"
            autoCorrect={false}
            editable={!save.isPending && !save.isSuccess}
            accessibilityLabel={FACTORY_CONFIG_PATH}
            style={styles.input}
          />
          {save.error ? (
            <Text accessibilityRole="alert" style={styles.error}>
              {save.error.message}
            </Text>
          ) : null}
          <View style={styles.actions}>
            {save.data ? (
              <Button onPress={review}>
                {t("factorySetup.reviewProposal", { number: save.data.pullRequest })}
              </Button>
            ) : null}
            {!save.data && access.status === "unlocked" ? (
              <Button onPress={propose} disabled={save.isPending || draft === original}>
                {t(save.isPending ? "factorySetup.proposing" : "projectFactory.lean.proposePolicy")}
              </Button>
            ) : null}
            {!save.data && access.status !== "unlocked" ? (
              <Button variant="outline" onPress={openUnlock}>
                {t("projectFactory.lean.privateFollowUps.unlock")}
              </Button>
            ) : null}
            <Button variant="ghost" onPress={cancel} disabled={save.isPending}>
              {t("common.actions.close")}
            </Button>
          </View>
        </>
      )}
      <OwnerUnlockDialog visible={unlock} onClose={closeUnlock} />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  editor: { padding: theme.spacing[3], gap: theme.spacing[2] },
  input: { minHeight: 220, maxHeight: 420, textAlignVertical: "top" },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: theme.spacing[2] },
  text: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  error: { color: theme.colors.statusDanger },
}));

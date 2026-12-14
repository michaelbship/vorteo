import { useCallback, useEffect, useRef, useState } from "react";
import { Text } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import {
  FACTORY_CONFIG_PATH,
  factoryLeanConfigPropose,
  factoryLeanConfigRead,
} from "../../../../../plugins/factory/shared/lean";
import { requestInstallationOwner } from "@/execution-installation/client";
import { useInstallationOwnerAccess } from "@/execution-installation/panel";
import {
  installationHostServerId,
  readExecutionInstallation,
} from "@/execution-installation/policy";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { openExternalUrl } from "@/utils/open-external-url";

type Policy = ReturnType<typeof factoryLeanConfigRead.output.parse>;
type SuccessfulProposal = Extract<
  ReturnType<typeof factoryLeanConfigPropose.output.parse>,
  { pullRequest: number }
>;

type Proposal = Pick<SuccessfulProposal, "pullRequest" | "url">;

export interface ApprovedSetupPolicy {
  repository: string;
  branch: string;
  commit: string;
}

interface Props {
  serverId: string;
  projectId: string;
  invoke(method: string, input: unknown): Promise<unknown>;
  onReady(policy: ApprovedSetupPolicy | null): void;
}

function draftPolicy(policy: Policy): string {
  const { file } = policy;
  const primary = policy.installations.find(({ seenAs }) => seenAs.includes("this"))?.id;
  const original =
    file === null
      ? { schema: "vorteo-factory", version: 1, ...(primary ? { order: [primary] } : {}) }
      : JSON.parse(file);
  return JSON.stringify({ ...original, mode: "lean" }, null, 2) + "\n";
}

function approvedPolicy(read: Policy, unavailable: string): ApprovedSetupPolicy | null {
  const problem = read.effective.sectionErrors[0]?.error;
  if (!read.repository || !read.defaultBranch || !read.commit || problem)
    throw new Error(problem ?? unavailable);
  if (read.effective.value.mode !== "lean" || read.activationBlock !== null) return null;
  return { repository: read.repository, branch: read.defaultBranch, commit: read.commit };
}

function policyEditor(policy: Policy | null): string | null {
  if (!policy?.defaultBranch || !policy.repository) return null;
  if (policy.proposalMode !== "github" && !policy.activationBlock) return null;
  return githubPolicyEditor(policy.repository, policy.defaultBranch, policy.file);
}

export function LeanSetupPolicy({ serverId, projectId, invoke, onReady }: Props) {
  const { t } = useTranslation();
  const owner = useInstallationOwnerAccess();
  const ownerHost = installationHostServerId(readExecutionInstallation()) === serverId;
  const canPropose = ownerHost && owner.status === "unlocked";
  const [policy, setPolicy] = useState<Policy | null>(null);
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<"read" | "propose" | null>("read");
  const [revision, setRevision] = useState(0);
  const proposing = useRef(false);

  useEffect(() => {
    let active = true;
    onReady(null);
    setError(null);
    setPending("read");
    void invoke(factoryLeanConfigRead.name, { projectId })
      .then((output) => {
        if (!active) return null;
        const read = factoryLeanConfigRead.output.parse(output);
        const approved = approvedPolicy(read, t("factorySetup.policyUnavailable"));
        setPolicy(read);
        onReady(approved);
        return read;
      })
      .catch((cause: unknown) => {
        if (!active) return;
        setPolicy(null);
        setError(cause instanceof Error ? cause.message : String(cause));
      })
      .finally(() => {
        if (active) setPending(null);
      });
    return () => {
      active = false;
    };
  }, [invoke, onReady, projectId, revision, t]);

  const refresh = useCallback(() => {
    onReady(null);
    setProposal(null);
    setPending("read");
    setRevision((current) => current + 1);
  }, [onReady]);

  const propose = useCallback(async () => {
    if (!policy?.commit || !canPropose || pending || proposing.current) return;
    proposing.current = true;
    setPending("propose");
    setError(null);
    try {
      const result = z.object({ output: factoryLeanConfigPropose.output }).parse(
        await requestInstallationOwner("factory/lean", "", {
          method: factoryLeanConfigPropose.name,
          input: {
            projectId,
            repository: policy.repository,
            defaultBranch: policy.defaultBranch,
            baseCommit: policy.commit,
            content: draftPolicy(policy),
          },
        }),
      ).output;
      if ("refused" in result) setError(result.refused);
      if (result.pullRequest && result.url)
        setProposal({ pullRequest: result.pullRequest, url: result.url });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      proposing.current = false;
      setPending(null);
    }
  }, [canPropose, pending, policy, projectId]);

  const githubEditor = policyEditor(policy);
  const showProposal = policy?.proposalMode === "app" && !githubEditor;
  const openProposal = useCallback(() => {
    if (proposal) void openExternalUrl(proposal.url);
  }, [proposal]);
  const openEditor = useCallback(() => {
    if (githubEditor) void openExternalUrl(githubEditor);
  }, [githubEditor]);
  const startProposal = useCallback(() => void propose(), [propose]);

  if (pending === "read") return <Text style={styles.text}>{t("factorySetup.reading")}</Text>;
  if (policy && approvedPolicy(policy, t("factorySetup.policyUnavailable")))
    return (
      <Text style={styles.text}>
        {t("factorySetup.policyReady", { repository: policy.repository })}
      </Text>
    );

  return (
    <>
      <Text style={styles.text}>
        {policy?.activationBlock ??
          t(githubEditor ? "factorySetup.manualPolicy" : "factorySetup.policyNeeded")}
      </Text>
      {error ? (
        <Text style={styles.text} accessibilityRole="alert">
          {error}
        </Text>
      ) : null}
      <SetupPolicyAction
        proposal={proposal}
        manualPolicy={githubEditor ? policy : null}
        showProposal={showProposal}
        canPropose={canPropose}
        pending={pending}
        openProposal={openProposal}
        openEditor={openEditor}
        startProposal={startProposal}
      />
      <Button variant="ghost" disabled={pending !== null} onPress={refresh}>
        {t("factorySetup.checkPolicy")}
      </Button>
    </>
  );
}

interface SetupPolicyActionProps {
  proposal: Proposal | null;
  manualPolicy: Policy | null;
  showProposal: boolean;
  canPropose: boolean;
  pending: "read" | "propose" | null;
  openProposal(): void;
  openEditor(): void;
  startProposal(): void;
}

function SetupPolicyAction(props: SetupPolicyActionProps) {
  const { t } = useTranslation();
  if (props.proposal)
    return (
      <Button variant="secondary" onPress={props.openProposal}>
        {t("factorySetup.reviewProposal", { number: props.proposal.pullRequest })}
      </Button>
    );
  const policy = props.manualPolicy;
  if (policy)
    return (
      <>
        <Text style={styles.text} selectable>
          {t("factorySetup.policyBase", {
            repository: policy.repository,
            commit: policy.commit,
            path: FACTORY_CONFIG_PATH,
          })}
        </Text>
        <Text style={styles.text} selectable>
          {draftPolicy(policy)}
        </Text>
        <Button variant="secondary" onPress={props.openEditor}>
          {t("factorySetup.openGitHubEditor")}
        </Button>
      </>
    );
  if (!props.showProposal) return null;
  if (!props.canPropose) return <Text style={styles.text}>{t("factorySetup.unlockOwner")}</Text>;
  return (
    <Button variant="secondary" disabled={props.pending !== null} onPress={props.startProposal}>
      {t(props.pending === "propose" ? "factorySetup.proposing" : "factorySetup.propose")}
    </Button>
  );
}

function githubPolicyEditor(repository: string, branch: string, file: string | null): string {
  const repo = `https://github.com/${repository}`;
  const ref = encodeURIComponent(branch);
  if (file === null)
    return `${repo}/new/${ref}?filename=${encodeURIComponent(FACTORY_CONFIG_PATH)}`;
  return `${repo}/edit/${ref}/${FACTORY_CONFIG_PATH}`;
}

const styles = StyleSheet.create((theme) => ({
  text: { color: theme.colors.foreground, fontSize: theme.fontSize.sm },
}));

import { useCallback, useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import { z } from "zod";
import { OwnerUnlockDialog } from "@/components/settings/owner-lock";
import { Button } from "@/components/ui/button";
import { isWeb } from "@/constants/platform";
import { OwnerAccessExpired, requestInstallationOwner } from "@/execution-installation/client";
import { useOwnerAccess, type OwnerAccess } from "@/execution-installation/owner-access";
import {
  installationHostServerId,
  readExecutionInstallation,
} from "@/execution-installation/policy";
import type { FactoryLeanView } from "../../../../../../plugins/factory/shared/lean";
import { Panel } from "../overview-kit";

/**
 * Private Acceptance follow-ups: findings an accepting reviewer noticed outside the issue. They are
 * read only through the verified installation owner bridge, never through plugin RPC, and live
 * only in this component's state: nothing is cached, persisted or forwarded.
 */
export const PRIVATE_FOLLOW_UPS_METHOD = "factory.lean.private-follow-ups.list";

const uuid = z.string().uuid();
const followUpsReply = z.strictObject({
  output: z.strictObject({
    findings: z
      .array(
        z.strictObject({
          id: uuid,
          issue: z.number().int().positive(),
          sha: z.string().regex(/^[0-9a-f]{40}$/u),
          text: z.string().min(1).max(500),
        }),
      )
      .max(25),
    nextBefore: uuid.nullable(),
  }),
});
type Finding = z.infer<typeof followUpsReply>["output"]["findings"][number];

interface Loaded {
  findings: Finding[];
  nextBefore: string | null;
}

type Failure = "expired" | "unavailable";

/** A failed read keeps only a fixed reason, never any text from the reply or the bridge. */
function failure(cause: unknown): Failure {
  return cause instanceof OwnerAccessExpired ? "expired" : "unavailable";
}

/** Whether the project's Lean view advertises this read; daemons without it omit the flag. */
export function advertisesPrivateFollowUps(
  view: Pick<FactoryLeanView, "readiness"> | null | undefined,
) {
  // COMPAT(ownerPrivateFollowUps): absent on daemons without the owner bridge read.
  return view?.readiness?.ownerPrivateFollowUps === true;
}

/** Marks the shared owner session expired; sources without `expire` fall back to a lock. */
function expireOwner(access: OwnerAccess): void {
  if (access.expire) access.expire();
  else void access.lock().catch(() => undefined);
}

/**
 * Renders only when the project's view advertises `readiness.ownerPrivateFollowUps`. Mount it
 * keyed by server and project, so a target change starts empty.
 */
export function LeanPrivateFollowUps({
  serverId,
  projectId,
  available,
}: {
  serverId: string;
  projectId: string;
  available: boolean;
}) {
  const { t } = useTranslation();
  const access = useOwnerAccess();
  // The owner bridge always reaches the Host that serves this app, so only that server's project
  // may show its findings; another server advertising the read with the same project id may not.
  const shown =
    available && isWeb && installationHostServerId(readExecutionInstallation()) === serverId;
  const unlocked = shown && access.status === "unlocked";
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [error, setError] = useState<Failure | null>(null);
  const [pending, setPending] = useState(false);
  const [unlockOpen, setUnlockOpen] = useState(false);
  // Each clear starts a new generation; a reply from an older one is discarded.
  const generation = useRef(0);
  // The owner access object is new on every render; keep it without re-running the read.
  const ownerAccess = useRef(access);
  ownerAccess.current = access;

  const clear = useCallback(() => {
    generation.current += 1;
    setLoaded(null);
    setPending(false);
  }, []);

  const load = useCallback(
    async (before: string | null) => {
      const current = generation.current;
      setPending(true);
      setError(null);
      try {
        const reply = followUpsReply.parse(
          await requestInstallationOwner("factory/lean", "", {
            method: PRIVATE_FOLLOW_UPS_METHOD,
            input: { projectId, ...(before ? { before } : {}) },
          }),
        );
        if (current !== generation.current) return;
        const page = reply.output;
        setLoaded((previous) => ({
          findings: before && previous ? [...previous.findings, ...page.findings] : page.findings,
          nextBefore: page.nextBefore,
        }));
        setPending(false);
      } catch (cause) {
        if (current !== generation.current) return;
        // A refused or failed read shows nothing private; the owner can unlock or retry.
        clear();
        const reason = failure(cause);
        setError(reason);
        // The server rejected the owner session, but the shared panel may still say unlocked,
        // which would hide Unlock and close its dialog at once. Expire it locally and at once, even
        // while another owner action is busy; unlocking again reloads the first page.
        if (reason === "expired") expireOwner(ownerAccess.current);
      }
    },
    [clear, projectId],
  );

  useEffect(() => {
    if (!unlocked) {
      clear();
      return;
    }
    void load(null);
    // Locking, an expired session or unmounting invalidates any reply still in flight.
    return clear;
  }, [unlocked, load, clear]);

  const retry = useCallback(() => void load(null), [load]);
  const older = useCallback(() => void load(loaded?.nextBefore ?? null), [load, loaded]);
  const showUnlock = useCallback(() => setUnlockOpen(true), []);
  const closeUnlock = useCallback(() => setUnlockOpen(false), []);

  if (!shown) return null;
  const errorText = error ? t(`projectFactory.lean.privateFollowUps.${error}`) : null;
  // Gate the rows in render, not only in the effect: the commit that locks must already hide them.
  const findings = unlocked ? (loaded?.findings ?? []) : [];
  return (
    <Panel
      title={t("projectFactory.lean.privateFollowUps.title")}
      testID="factory-private-follow-ups"
    >
      <View style={styles.content}>
        {errorText ? (
          <Text style={styles.text} accessibilityRole="alert">
            {errorText}
          </Text>
        ) : null}
        {!unlocked ? (
          <>
            <Text style={styles.text}>{t("projectFactory.lean.privateFollowUps.locked")}</Text>
            <Button variant="outline" onPress={showUnlock}>
              {t("projectFactory.lean.privateFollowUps.unlock")}
            </Button>
          </>
        ) : null}
        {unlocked && error ? (
          <Button variant="outline" onPress={retry} disabled={pending}>
            {t("common.actions.retry")}
          </Button>
        ) : null}
        {unlocked && loaded?.findings.length === 0 ? (
          <Text style={styles.text}>{t("projectFactory.lean.privateFollowUps.empty")}</Text>
        ) : null}
        {findings.map((finding) => (
          <View key={finding.id} style={styles.finding} testID="factory-private-follow-up">
            <Text style={styles.label}>
              {t("projectFactory.lean.privateFollowUps.finding", {
                issue: finding.issue,
                commit: finding.sha.slice(0, 7),
              })}
            </Text>
            <Text style={styles.text} selectable>
              {finding.text}
            </Text>
          </View>
        ))}
        {unlocked && loaded?.nextBefore ? (
          <Button variant="ghost" onPress={older} disabled={pending}>
            {t("projectFactory.lean.privateFollowUps.older")}
          </Button>
        ) : null}
      </View>
      <OwnerUnlockDialog visible={unlockOpen} onClose={closeUnlock} />
    </Panel>
  );
}

const styles = StyleSheet.create((theme) => ({
  content: { gap: theme.spacing[2] },
  finding: { gap: 2 },
  label: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  text: { color: theme.colors.foreground, fontSize: theme.fontSize.sm },
}));

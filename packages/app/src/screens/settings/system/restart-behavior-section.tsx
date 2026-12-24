import { useHostFeature } from "@/runtime/host-features";
import { useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { useDaemonConfig } from "@/hooks/use-daemon-config";
import { SettingsCard } from "@/components/settings";
import { SettingsSection } from "@/components/settings/headings/settings-section";
import { RestartRecoveryCard } from "../restart-recovery-card";
import { IdleRuntimeCleanupCard } from "../idle-runtime-cleanup-card";
import { BlockedWorkReviewCard } from "../blocked-work-review-card";
import { TypedQuestionsRow } from "../typed-questions-row";

/**
 * What the Host does with threads by itself, as one card: resume them after a restart, release
 * idle ones, review ones that stopped unfinished, and find questions typed in a reply. Each row
 * draws only on a Host that supports it, so the card lists them here rather than leaving an empty
 * divider. Hosts that support none show nothing.
 */
export function RestartBehaviorSection({ serverId }: { serverId: string }) {
  const resume = useHostFeature(serverId, "resumeOnStartupSetting");
  const idle = useHostFeature(serverId, "idleRuntimeCleanupSetting");
  const blocked = useHostFeature(serverId, "blockedWorkReviewSetting");
  const connected = useHostRuntimeIsConnected(serverId);
  const { config } = useDaemonConfig(serverId);
  // COMPAT(questionExtraction): older daemons omit the key and cannot store the choice.
  const typed = Boolean(config?.questionExtraction);
  if (!connected || !config || (!resume && !idle && !blocked && !typed)) return null;
  return (
    <SettingsSection title="Threads" testID="system-restart-behavior">
      <SettingsCard>
        {resume ? <RestartRecoveryCard key="resume" serverId={serverId} /> : null}
        {idle ? <IdleRuntimeCleanupCard key="idle" serverId={serverId} /> : null}
        {blocked ? <BlockedWorkReviewCard key="blocked" serverId={serverId} /> : null}
        {typed ? <TypedQuestionsRow key="typed" serverId={serverId} /> : null}
      </SettingsCard>
    </SettingsSection>
  );
}

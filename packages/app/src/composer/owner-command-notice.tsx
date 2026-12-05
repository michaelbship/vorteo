import { useCallback, useState, useSyncExternalStore } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { Button } from "@/components/ui/button";
import { useHostRuntimeClient } from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import { toErrorMessage } from "@/utils/error-messages";
import { findRunningOwnerCommandId, resolveOwnerCommand } from "./owner-command";
import type { ComposerTextSource } from "./text-source";

/**
 * Says where a "!" line will run before the owner sends it, and offers to stop a command that
 * is still running. A command runs on the thread's server, as that server's account, not on
 * the device the owner types on.
 */
export function ComposerOwnerCommandNotice({
  serverId,
  agentId,
  textSource,
  hasAttachments,
}: {
  serverId: string;
  agentId: string | undefined;
  textSource: ComposerTextSource;
  hasAttachments: boolean;
}) {
  const client = useHostRuntimeClient(serverId);
  const supported = useSessionStore(
    (state) => state.sessions[serverId]?.serverInfo?.features?.ownerCommand === true,
  );
  const machine = useSessionStore((state) => state.sessions[serverId]?.serverInfo?.hostname);
  const account = useSessionStore(
    (state) => state.sessions[serverId]?.serverInfo?.ownerCommandAccount,
  );
  const runningId = useSessionStore((state) => {
    const session = state.sessions[serverId];
    if (!session || !agentId) return null;
    return (
      findRunningOwnerCommandId(session.agentStreamHead.get(agentId) ?? []) ??
      findRunningOwnerCommandId(session.agentStreamTail.get(agentId) ?? [])
    );
  });
  const readsAsCommand = useCallback(
    () =>
      resolveOwnerCommand({
        text: textSource.getSnapshot(),
        hasAttachments,
        supported: supported && agentId !== undefined,
      }) !== null,
    [agentId, hasAttachments, supported, textSource],
  );
  const isCommand = useSyncExternalStore(textSource.subscribe, readsAsCommand, readsAsCommand);
  const [stopError, setStopError] = useState<string | null>(null);
  const [stopping, setStopping] = useState(false);
  const stop = useCallback(() => {
    if (!client || !agentId || !runningId) return;
    setStopError(null);
    setStopping(true);
    const run = async () => {
      try {
        const result = await client.cancelOwnerCommand(agentId, runningId);
        if (result.error) setStopError(result.error);
      } catch (error) {
        setStopError(
          error instanceof Error ? toErrorMessage(error) : "The command was not stopped.",
        );
      } finally {
        setStopping(false);
      }
    };
    void run();
  }, [agentId, client, runningId]);

  if (runningId) {
    return (
      <View style={styles.row} testID="composer-owner-command-running">
        <Text accessibilityRole="text" style={styles.notice}>
          {stopError ?? "Your command is still running."}
        </Text>
        <Button variant="outline" size="sm" loading={stopping} onPress={stop}>
          Stop command
        </Button>
      </View>
    );
  }
  if (!isCommand) return null;
  const where = machine ? ` on ${machine}` : " on this thread's server";
  const who = account ? ` as ${account}` : "";
  return (
    <Text accessibilityRole="text" style={styles.notice} testID="composer-owner-command-notice">
      {`Runs as a command${where}${who}, not sent as a message. Its output goes to the agent.`}
    </Text>
  );
}

const styles = StyleSheet.create((theme) => ({
  row: { flexDirection: "row", alignItems: "center", gap: theme.spacing[2] },
  notice: { flexShrink: 1, fontSize: theme.fontSize.sm, color: theme.colors.foregroundMuted },
}));

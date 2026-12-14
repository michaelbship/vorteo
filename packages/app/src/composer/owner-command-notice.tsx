import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { Button } from "@/components/ui/button";
import { useHostRuntimeClient } from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import { toErrorMessage } from "@/utils/error-messages";
import {
  decideOwnerCommand,
  trackOwnerCommandIntent,
  type OwnerCommandDecision,
  type OwnerCommandIntent,
} from "./owner-command";
import { useRunningOwnerCommandId } from "./reply-command";
import { useReplyCommandMarks } from "./reply-command-marks";
import type { ComposerTextSource } from "./text-source";

export interface OwnerCommandIntentReader {
  /** The message box reports each edit the owner makes in it, before the text changes. */
  noteTyped(text: string): void;
  /** True when this exact text is what the owner typed as a command. */
  typedAsCommand(text: string): boolean;
  /** Edit first just put this reply's command text in the box, or it was put back. */
  noteEditFirst(text: string): void;
  /** This text, about to be sent, is still the command Edit first put in the box. */
  fromEditFirst(text: string): boolean;
}

/** One per composer: the send path and the notice must agree on what was typed. */
export function useOwnerCommandIntent(
  textSource: ComposerTextSource,
  /** The box's draft store key: Edit first's mark is kept under it. */
  draftKey: string | undefined,
): OwnerCommandIntentReader {
  const state = useRef<OwnerCommandIntent>({ text: "", typed: false });
  // The box's live text, and the texts typed since the draft store last published one: a
  // published text among them is the owner's own edit arriving late, not a replacement.
  const live = useRef("");
  const typedSince = useRef(new Set<string>());
  const reader = useMemo<OwnerCommandIntentReader>(() => {
    // Another thread's text, or a restored draft, was never typed here.
    const thread = draftKey ?? "";
    state.current = { text: textSource.getSnapshot(), typed: false };
    live.current = textSource.getSnapshot();
    typedSince.current = new Set();
    const mark = () => (thread ? (useReplyCommandMarks.getState().marks[thread] ?? null) : null);
    const setMark = (text: string | null) => {
      if (thread) useReplyCommandMarks.getState().setMark(thread, text);
    };
    return {
      noteTyped: (text) => {
        state.current = trackOwnerCommandIntent(state.current, text, "typed");
        // Edited or not, the command stays the reply's: the mark follows the owner's edits from
        // the marked text, and an emptied box lets it go.
        if (mark() === live.current) setMark(text);
        live.current = text;
        typedSince.current.add(text);
      },
      typedAsCommand: (text) => state.current.typed && state.current.text === text,
      noteEditFirst: (text) => {
        setMark(text);
        live.current = text;
      },
      fromEditFirst: (text) => text.trim() !== "" && mark() === text,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a thread switch resets it
  }, [draftKey, textSource]);
  useEffect(
    () =>
      textSource.subscribe(() => {
        const next = textSource.getSnapshot();
        // Any change the box did not report as an edit was given to it, not typed.
        state.current = trackOwnerCommandIntent(state.current, next, "replaced");
        if (typedSince.current.has(next)) {
          typedSince.current = new Set([live.current]);
          return;
        }
        typedSince.current = new Set();
        live.current = next;
        // Replaced by another text, such as a restored prompt, or emptied: no longer the reply's.
        const thread = draftKey ?? "";
        const marked = thread ? useReplyCommandMarks.getState().marks[thread] : undefined;
        if (marked !== undefined && marked !== next) {
          useReplyCommandMarks.getState().setMark(thread, null);
        }
      }),
    [draftKey, reader, textSource],
  );
  return reader;
}

/** Where a command runs: the thread's server and its account, never the owner's device. */
export function useOwnerCommandTarget(serverId: string): string {
  const machine = useSessionStore((state) => state.sessions[serverId]?.serverInfo?.hostname);
  const account = useSessionStore(
    (state) => state.sessions[serverId]?.serverInfo?.ownerCommandAccount,
  );
  return `${machine ? `on ${machine}` : "on this thread's server"}${account ? ` as ${account}` : ""}`;
}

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
  intent,
}: {
  serverId: string;
  agentId: string | undefined;
  textSource: ComposerTextSource;
  hasAttachments: boolean;
  intent: OwnerCommandIntentReader;
}) {
  const client = useHostRuntimeClient(serverId);
  const supported = useSessionStore(
    (state) => state.sessions[serverId]?.serverInfo?.features?.ownerCommand === true,
  );
  const target = useOwnerCommandTarget(serverId);
  const runningId = useRunningOwnerCommandId(serverId, agentId);
  const readAction = useCallback((): OwnerCommandDecision["action"] => {
    const text = textSource.getSnapshot();
    return decideOwnerCommand({
      text,
      hasAttachments,
      supported: supported && agentId !== undefined,
      typed: intent.typedAsCommand(text),
      gesture: "send",
    }).action;
  }, [agentId, hasAttachments, intent, supported, textSource]);
  const action = useSyncExternalStore(textSource.subscribe, readAction, readAction);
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
        else if (!result.canceled) setStopError("The command has already stopped or finished.");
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
  if (action === "message") return null;
  return (
    <Text accessibilityRole="text" style={styles.notice} testID="composer-owner-command-notice">
      {action === "run"
        ? `Runs as a command ${target}, not sent as a message. Its output goes to the agent.`
        : `A command to run ${target}. You will be asked before it runs.`}
    </Text>
  );
}

const styles = StyleSheet.create((theme) => ({
  row: { flexDirection: "row", alignItems: "center", gap: theme.spacing[2] },
  notice: { flexShrink: 1, fontSize: theme.fontSize.sm, color: theme.colors.foregroundMuted },
}));

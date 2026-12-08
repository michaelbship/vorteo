import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Text, View, type TextStyle } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { AdaptiveModalSheet } from "@/components/adaptive-modal-sheet";
import {
  ActionFooter,
  ActionFooterLeading,
  ActionFooterTrailing,
} from "@/components/ui/action-footer";
import { Button } from "@/components/ui/button";
import { isWeb } from "@/constants/platform";
import { CODE_SURFACE_DATASET } from "@/styles/code-surface";
import {
  pendingOwnerCommand,
  replyCommandNotes,
  showHiddenCharacters,
  showReplyCommand,
  type PendingOwnerCommand,
} from "./owner-command";

/** Presses on Run command in this first moment are ignored: a double click on Run lands here. */
const REPLY_RUN_DELAY_MS = 500;

/**
 * Asks before a command the owner did not type key by key is run. The whole command is shown
 * in the app's own sheet, every line of it and scrollable, with characters that cannot be
 * seen written out, and with the machine and account it would run on. Declining leaves the
 * text with the owner, unsent and not run. The question belongs to the thread it was asked
 * in: if the owner is taken to another thread while it is open, it is gone, not carried over.
 *
 * Run on a block in an agent's reply asks the same question, with more care, because a reply
 * is model output that a page or file the agent read can shape. The advice comes before the
 * command; the command is drawn left to right with every character outside plain ASCII written
 * out; and Run command takes no press until half a second has passed and the start and the end
 * of the command have both been on screen. The sheet keeps the text it was given and runs
 * exactly that; the reply cannot change it afterwards.
 */
export function useOwnerCommandConfirmation(input: {
  target: string;
  /** The thread's working folder, where the command runs. */
  folder: string | undefined;
  thread: string | undefined;
  /** Confirmed from the message box; `origin` is "reply" for text Edit first put there. */
  run: (command: string, text: string, origin?: "reply") => void;
  /** Declined: the composer puts the text back if the gesture that asked had cleared it. */
  declined: (text: string, origin?: "reply") => void;
  /** Confirmed from a reply: runs without touching the message box. */
  runReply: (command: string) => void;
  /** Puts "!" and the reply's command in the empty message box, for the owner to change. */
  edit: (command: string) => void;
  /** The message box is empty, so Edit first loses nothing the owner typed. */
  canEdit: boolean;
}): {
  ask: (command: string, text: string) => void;
  /** Asks about a reply's command: from Run (no `text`), or as Edit first put it in the box. */
  askReply: (command: string, text?: string) => void;
  sheet: ReactNode;
} {
  const { target, folder, thread, run, declined, runReply, edit, canEdit } = input;
  const [asked, setAsked] = useState<PendingOwnerCommand | null>(null);
  const [settled, setSettled] = useState(false);
  const [seenWhole, setSeenWhole] = useState(false);
  const request = pendingOwnerCommand(asked, thread);
  const fromReply = request?.origin === "reply";
  const ask = useCallback(
    (command: string, text: string) => setAsked({ command, text, thread }),
    [thread],
  );
  const askReply = useCallback(
    (command: string, text = "") => {
      setSettled(false);
      setSeenWhole(false);
      setAsked({ command, text, thread, origin: "reply" });
    },
    [thread],
  );
  useEffect(() => {
    if (asked?.origin !== "reply") return undefined;
    const timer = setTimeout(() => setSettled(true), REPLY_RUN_DELAY_MS);
    return () => clearTimeout(timer);
  }, [asked]);
  const markSeenWhole = useCallback(() => setSeenWhole(true), []);
  const canRun = !fromReply || (settled && seenWhole);
  // Text that came from the message box goes back to it if the gesture that asked cleared it.
  const cancel = useCallback(() => {
    setAsked(null);
    if (request && request.text !== "") declined(request.text, request.origin);
  }, [declined, request]);
  const confirm = useCallback(() => {
    if (!request || !canRun) return;
    setAsked(null);
    // Run on a reply's block leaves the message box alone; text from the box is sent from it.
    if (request.origin === "reply" && request.text === "") runReply(request.command);
    else run(request.command, request.text, request.origin);
  }, [canRun, request, run, runReply]);
  const editFirst = useCallback(() => {
    if (!request) return;
    setAsked(null);
    edit(request.command);
  }, [edit, request]);
  const header = useMemo(() => ({ title: "Run this command?" }), []);
  const footer = useMemo(
    () => (
      <ActionFooter>
        <ActionFooterLeading>
          <Button variant="ghost" onPress={cancel} testID="owner-command-confirm-cancel">
            Cancel
          </Button>
        </ActionFooterLeading>
        <ActionFooterTrailing>
          {fromReply && request?.text === "" && canEdit ? (
            <Button variant="outline" onPress={editFirst} testID="owner-command-confirm-edit">
              Edit first
            </Button>
          ) : null}
          <Button onPress={confirm} disabled={!canRun} testID="owner-command-confirm-run">
            Run command
          </Button>
        </ActionFooterTrailing>
      </ActionFooter>
    ),
    [canEdit, canRun, cancel, confirm, editFirst, fromReply, request?.text],
  );
  const sheet = request ? (
    <AdaptiveModalSheet
      visible
      header={header}
      footer={footer}
      onClose={cancel}
      testID="owner-command-confirm"
    >
      {fromReply ? (
        <ReplyCommandBody
          key={request.command}
          command={request.command}
          target={target}
          folder={folder}
          change={whereToChange(request.text, canEdit)}
          waiting={settled && !seenWhole}
          onSeenWhole={markSeenWhole}
        />
      ) : (
        <TypedCommandBody command={request.command} target={target} />
      )}
    </AdaptiveModalSheet>
  ) : null;
  return { ask, askReply, sheet };
}

/** Where the owner changes a reply's command: Edit first, or the message box that holds it. */
type ReplyCommandChange = "edit-first" | "in-box" | "empty-box";

function whereToChange(text: string, canEdit: boolean): ReplyCommandChange {
  if (text !== "") return "in-box";
  return canEdit ? "edit-first" : "empty-box";
}

function TypedCommandBody({ command, target }: { command: string; target: string }) {
  const shown = showHiddenCharacters(command);
  return (
    <View style={styles.body}>
      {/* Above the command, so a long one cannot push it out of view. */}
      <Text style={styles.note} testID="owner-command-confirm-target">
        {`It runs ${target}, not on this device. Its output goes to the agent.`}
      </Text>
      <View style={styles.command} dataSet={CODE_SURFACE_DATASET}>
        <Text
          selectable
          style={[styles.commandText, NO_LIGATURES]}
          testID="owner-command-confirm-command"
        >
          {shown}
        </Text>
      </View>
      {shown === command ? null : (
        <Text style={styles.note} testID="owner-command-confirm-hidden">
          This text holds characters that cannot be seen. Each is written out above as its code,
          such as ⟨U+202E⟩.
        </Text>
      )}
      <Text style={styles.note}>
        To send this text as a message instead, cancel and put a space before the first character.
      </Text>
    </View>
  );
}

/**
 * A reply's command. Everything the owner should weigh comes before it, so the command is the
 * last thing in the body, and markers at its start and end report when each has been on screen.
 */
function ReplyCommandBody({
  command,
  target,
  folder,
  change,
  waiting,
  onSeenWhole,
}: {
  command: string;
  target: string;
  folder: string | undefined;
  change: ReplyCommandChange;
  /** Half a second has passed and the end of the command has still not been on screen. */
  waiting: boolean;
  onSeenWhole: () => void;
}) {
  const { startRef, endRef } = useSeenWhole(onSeenWhole);
  const notes = replyCommandNotes(command);
  const where = folder ? `in ${folder}` : "in the thread's folder";
  return (
    <View style={styles.body}>
      <Text style={styles.note} testID="owner-command-confirm-target">
        {`It runs ${target}, ${where}, through that account's login shell, which may not be bash. It does not run on this device. Its output goes to the agent.`}
      </Text>
      <Text style={styles.source} testID="owner-command-confirm-source">
        The agent wrote this. Read all of it before you run it.
      </Text>
      <ReplyCommandWarnings notes={notes} change={change} />
      {waiting ? (
        <Text style={styles.warning} testID="owner-command-confirm-scroll">
          Run command waits until you have scrolled to the end of the command.
        </Text>
      ) : null}
      <View style={styles.command} dataSet={CODE_SURFACE_DATASET}>
        <View ref={startRef} style={styles.mark} testID="owner-command-confirm-command-start" />
        <Text
          selectable
          style={[styles.commandText, LEFT_TO_RIGHT, NO_LIGATURES]}
          testID="owner-command-confirm-command"
        >
          {showReplyCommand(command)}
        </Text>
      </View>
      {/* Below the box and clear of it, so the last line is out of the scroller's bottom fade
          by the time this comes into view. */}
      <View ref={endRef} style={styles.endMark} testID="owner-command-confirm-command-end" />
    </View>
  );
}

// Stored order, left to right: letters that run right to left cannot reorder what is shown.
const LEFT_TO_RIGHT = {
  writingDirection: "ltr",
  ...(isWeb ? { unicodeBidi: "bidi-override", direction: "ltr" } : {}),
} as TextStyle;

// One glyph for each character: a code font the owner picks may otherwise join "!=" or "->".
const NO_LIGATURES = (isWeb ? { fontVariantLigatures: "none" } : {}) as TextStyle;

/**
 * Reports once the start and the end of the command have each been on screen, however the
 * owner got there. It can only watch on the web; elsewhere it never reports, so Run command
 * stays shut rather than open.
 */
function useSeenWhole(onSeenWhole: () => void): {
  startRef: (node: unknown) => void;
  endRef: (node: unknown) => void;
} {
  const seen = useRef({ start: false, end: false });
  return useMemo(() => {
    const observers = new Map<"start" | "end", IntersectionObserver>();
    const mark = (part: "start" | "end") => {
      seen.current[part] = true;
      if (seen.current.start && seen.current.end) onSeenWhole();
    };
    const watch = (part: "start" | "end") => (node: unknown) => {
      observers.get(part)?.disconnect();
      observers.delete(part);
      if (!node) return;
      // Where nothing can watch, the command is never marked as seen: Run command stays shut.
      // Run on a reply's block is offered only where the question can watch.
      if (!isWeb || typeof IntersectionObserver === "undefined") return;
      const observer = new IntersectionObserver((entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        observer.disconnect();
        mark(part);
      });
      observer.observe(node as Element);
      observers.set(part, observer);
    };
    return { startRef: watch("start"), endRef: watch("end") };
  }, [onSeenWhole]);
}

/** Advice about a reply's command. It never decides whether to ask: Run always asks. */
// The command is already in the box when the question came from it.
const PLACEHOLDER_ADVICE: Record<ReplyCommandChange, string> = {
  "edit-first": "Use Edit first to replace it.",
  "in-box": "Cancel and change it in the message box.",
  "empty-box": "Empty the message box, then use Edit first to replace it.",
};

function ReplyCommandWarnings({
  notes,
  change,
}: {
  notes: ReturnType<typeof replyCommandNotes>;
  change: ReplyCommandChange;
}) {
  const warnings: string[] = [];
  if (notes.lines > 1) {
    warnings.push(
      `${notes.lines} lines. They run one after another; a line that fails does not stop the next.`,
    );
  }
  if (notes.outsideAscii) {
    warnings.push(
      `It holds characters outside plain ASCII, written out below as codes such as ${notes.outsideAscii}. A letter from another alphabet can pass for a Latin one.`,
    );
  }
  if (notes.sudo) {
    warnings.push("It uses sudo, which cannot ask for your password here, so it may fail.");
  }
  if (notes.placeholder) {
    warnings.push(`"${notes.placeholder}" looks like a placeholder. ${PLACEHOLDER_ADVICE[change]}`);
  }
  if (warnings.length === 0) return null;
  return (
    <View style={styles.warnings} testID="owner-command-confirm-warnings">
      {warnings.map((warning) => (
        <Text key={warning} style={styles.warning}>
          {warning}
        </Text>
      ))}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  body: { padding: theme.spacing[4], gap: theme.spacing[3] },
  command: {
    padding: theme.spacing[3],
    borderRadius: theme.borderRadius.md,
    backgroundColor: theme.colors.surface2,
  },
  commandText: {
    fontFamily: theme.fontFamily.mono,
    fontSize: theme.fontSize.sm,
    color: theme.colors.foreground,
  },
  mark: { height: 1 },
  // Further below the command than the scroller's 24 px bottom fade reaches.
  endMark: { height: 1, marginTop: theme.spacing[8] },
  note: { fontSize: theme.fontSize.sm, color: theme.colors.foregroundMuted },
  source: { fontSize: theme.fontSize.sm, color: theme.colors.foreground },
  warnings: { gap: theme.spacing[1] },
  warning: { fontSize: theme.fontSize.sm, color: theme.colors.statusWarning },
}));

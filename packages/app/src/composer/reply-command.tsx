import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import type { ComposerEditingSession } from "@/composer/editing-session";
import { useSessionStore } from "@/stores/session-store";
import { isWeb } from "@/constants/platform";
import {
  findRunningOwnerCommandId,
  readFences,
  replyCommandRun,
  type ReplyCommandRefusal,
  type ReplyFences,
} from "./owner-command";

/** What a thread lends the code blocks in its agent's replies. */
export interface ReplyCommandRunner {
  /** Opens the thread's question with exactly this text. Nothing runs until it is confirmed. */
  ask(command: string): void;
  /** One of the owner's commands is still running in the thread. */
  busy: boolean;
}

interface FinishedReply {
  finished: boolean;
  /** Which of the reply's blocks were closed, and its open last block if any. */
  fences: ReplyFences;
}

const NOT_A_REPLY: FinishedReply = {
  finished: false,
  fences: { closedBlocks: new Set(), openBlock: null },
};
const RunnerContext = createContext<ReplyCommandRunner | null>(null);
const FinishedReplyContext = createContext<FinishedReply>(NOT_A_REPLY);

export function ReplyCommandRunnerScope({
  runner,
  children,
}: {
  runner: ReplyCommandRunner | null;
  children: ReactNode;
}) {
  return <RunnerContext.Provider value={runner}>{children}</RunnerContext.Provider>;
}

/**
 * Marks an agent's reply. Only its code blocks can offer Run, and only once it is finished:
 * a reply still arriving, or cut short for length, can end partway through a command. Its text
 * says which blocks were closed; a reply stopped part way leaves its last block open.
 */
export function FinishedReplyScope({
  finished,
  source,
  children,
}: {
  finished: boolean;
  /** The reply's markdown, as it is drawn. */
  source: string;
  children: ReactNode;
}) {
  const value = useMemo<FinishedReply>(
    () => (finished ? { finished, fences: readFences(source) } : NOT_A_REPLY),
    [finished, source],
  );
  return <FinishedReplyContext.Provider value={value}>{children}</FinishedReplyContext.Provider>;
}

/**
 * The thread's side. Its replies offer Run only when the daemon offers owner commands to this
 * connection, which it does only for the owner's app signed in with its password and connected
 * directly, and while the thread's message box is there to ask. Otherwise there is no button.
 */
export function ThreadReplyCommands({
  serverId,
  agentId,
  editingSession,
  enabled,
  children,
}: {
  serverId: string;
  agentId: string;
  editingSession: ComposerEditingSession;
  enabled: boolean;
  children: ReactNode;
}) {
  const supported = useSessionStore(
    (state) => state.sessions[serverId]?.serverInfo?.features?.ownerCommand === true,
  );
  const canAsk = useSyncExternalStore(
    editingSession.subscribe,
    editingSession.canAskToRunCommand,
    editingSession.canAskToRunCommand,
  );
  const busy = useRunningOwnerCommandId(serverId, agentId) !== null;
  const runner = useMemo<ReplyCommandRunner | null>(
    () => (enabled && supported && canAsk ? { ask: editingSession.askToRunCommand, busy } : null),
    [busy, canAsk, editingSession, enabled, supported],
  );
  return <ReplyCommandRunnerScope runner={runner}>{children}</ReplyCommandRunnerScope>;
}

/** The owner command still running in a thread, by the ID the daemon stops it with. */
export function useRunningOwnerCommandId(
  serverId: string,
  agentId: string | undefined,
): string | null {
  return useSessionStore((state) => {
    const session = state.sessions[serverId];
    if (!session || !agentId) return null;
    return (
      findRunningOwnerCommandId(session.agentStreamHead.get(agentId) ?? []) ??
      findRunningOwnerCommandId(session.agentStreamTail.get(agentId) ?? [])
    );
  });
}

/** What a code block shows: Run, the reason it has none, or nothing. */
export type ReplyCommandControl =
  | { kind: "run"; busy: boolean; ask: () => void }
  | { kind: "refused"; reason: ReplyCommandRefusal };

/**
 * The question can hold Run command until the whole command has been on screen only where it
 * can watch the command come into view. Elsewhere there is no Run at all: it fails closed.
 */
function canWatchTheQuestion(): boolean {
  return isWeb && typeof IntersectionObserver !== "undefined";
}

/** Run for one code block: null when the block offers none and has no reason to give. */
export function useReplyCommand(
  language: string | null | undefined,
  code: string,
): ReplyCommandControl | null {
  const runner = useContext(RunnerContext);
  const reply = useContext(FinishedReplyContext);
  const offer = canWatchTheQuestion()
    ? replyCommandRun({
        language,
        code,
        supported: runner !== null,
        finished: reply.finished,
        running: runner?.busy ?? false,
        ...reply.fences,
      })
    : null;
  const command = offer?.kind === "run" ? offer.command : null;
  const busy = offer?.kind === "run" ? offer.busy : false;
  // The question is handed this text when Run is pressed and keeps it; a reply that changes
  // afterwards cannot change what runs.
  const ask = useCallback(() => {
    if (command !== null && !busy) runner?.ask(command);
  }, [busy, command, runner]);
  if (offer?.kind === "refused") return offer;
  return command === null ? null : { kind: "run", busy, ask };
}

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
  readReplyFences,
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

const NO_FENCES: ReplyFences = { runnable: false, openBlock: null };
const NOT_A_REPLY: FinishedReply = { finished: false, fences: NO_FENCES };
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
 * a reply still arriving, or cut short for length, can end partway through a command. Which
 * blocks were closed is read inside the renderer, from the text it draws (`ReplyFencesScope`);
 * until then no block is known closed, so none offers Run.
 */
export function FinishedReplyScope({
  finished,
  children,
}: {
  finished: boolean;
  children: ReactNode;
}) {
  const value = useMemo<FinishedReply>(
    () => (finished ? { finished, fences: NO_FENCES } : NOT_A_REPLY),
    [finished],
  );
  return <FinishedReplyContext.Provider value={value}>{children}</FinishedReplyContext.Provider>;
}

/**
 * Reads a finished reply's fences from the markdown exactly as the renderer prepared it, after
 * its HTML normalisation and other rewriting, so the reading and the drawn blocks agree.
 */
export function ReplyFencesScope({ source, children }: { source: string; children: ReactNode }) {
  const reply = useContext(FinishedReplyContext);
  const offersRun = useContext(RunnerContext) !== null;
  // Read only where a block could offer Run: a finished reply in a thread that lends Run, with
  // a fence in it. Otherwise no block is known closed.
  const value = useMemo<FinishedReply>(
    () =>
      reply.finished && offersRun && /`{3}|~{3}/.test(source)
        ? { finished: true, fences: readReplyFences(source) }
        : { finished: reply.finished, fences: NO_FENCES },
    [offersRun, reply.finished, source],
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
  // A reply's command runs only where the daemon records that it came from the reply, so its
  // text never reaches the agent as the owner's own words.
  const supported = useSessionStore((state) => {
    const features = state.sessions[serverId]?.serverInfo?.features;
    return features?.ownerCommand === true && features.ownerCommandOrigin === true;
  });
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
    if (!agentId || session?.serverInfo?.features?.ownerCommand !== true) return null;
    return findRunningOwnerCommandId(
      session.agentStreamTail.get(agentId) ?? [],
      session.agentStreamHead.get(agentId) ?? [],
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

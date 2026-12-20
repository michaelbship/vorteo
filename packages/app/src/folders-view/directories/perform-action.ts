import { DIRECTORY_WORDS as words } from "./words";

export interface DirectoryFeedback {
  pending: boolean;
  message: string;
}

interface PerformDirectoryActionInput {
  confirm: () => Promise<boolean>;
  run: () => Promise<string | null>;
  setFeedback: (feedback: DirectoryFeedback) => void;
}

// The owner confirms first; "Updating" shows only once the action really starts, and a
// cancelled confirmation leaves the earlier message as it was.
export async function performDirectoryAction(input: PerformDirectoryActionInput): Promise<void> {
  if (!(await input.confirm())) return;
  input.setFeedback({ pending: true, message: words.updatingDirectory });
  try {
    const message = await input.run();
    input.setFeedback({ pending: false, message: message ?? "" });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    input.setFeedback({ pending: false, message });
  }
}

export type TerminalCount = { kind: "known"; count: number } | { kind: "unknown" };

interface ArchiveConfirmMessageInput {
  terminals: TerminalCount;
  closeTerminals: (count: number) => string;
}

// Names how many terminals close; says nothing when none do, and keeps the plain warning when
// the count could not be read.
export function archiveConfirmMessage(input: ArchiveConfirmMessageInput): string {
  const { terminals, closeTerminals } = input;
  if (terminals.kind === "unknown") return `${words.archiveMessage} ${words.archiveTerminalsClose}`;
  if (terminals.count === 0) return words.archiveMessage;
  return `${words.archiveMessage} ${closeTerminals(terminals.count)}`;
}

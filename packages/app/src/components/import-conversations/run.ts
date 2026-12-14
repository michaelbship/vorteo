import type {
  DaemonClient,
  ImportConversationResultItem,
} from "@getpaseo/client/internal/daemon-client";
import type { ConversationSelection } from "@/components/import-conversations/model";
import type { FlowAction, SentConversation } from "@/components/import-conversations/flow";
import { isConnectionError, toErrorMessage } from "@/utils/error-messages";

/** Results stream in one by one; the screen takes them a few times a second. */
export const RUN_FLUSH_MS = 250;

export interface RunImportInput {
  client: Pick<DaemonClient, "importConversations">;
  attempt: number;
  toSend: ConversationSelection[];
  /** The same conversations, with what the screen needs to name them if no answer comes. */
  sent: SentConversation[];
  newProjects: "create" | "skip";
  /** Aborting it asks the Host to stop before its next conversation. */
  stopSignal?: AbortSignal;
  dispatch: (action: FlowAction) => void;
  flushMs?: number;
}

/**
 * Sends one run or retry and feeds its streamed results to the flow. Resolves
 * with the Host's final results, or none when the run ended without them.
 */
export async function runConversationImport(
  input: RunImportInput,
): Promise<ReadonlyArray<ImportConversationResultItem>> {
  const { attempt, dispatch } = input;
  dispatch({
    type: "runStarted",
    attempt,
    total: input.toSend.length,
    newProjects: input.newProjects,
  });
  let buffered: ImportConversationResultItem[] = [];
  let answered = 0;
  const flush = () => {
    if (buffered.length === 0) return;
    dispatch({ type: "runItems", attempt, items: buffered, done: answered });
    buffered = [];
  };
  const timer = setInterval(flush, input.flushMs ?? RUN_FLUSH_MS);
  try {
    const result = await input.client.importConversations(
      { conversations: input.toSend, newProjects: input.newProjects },
      {
        onItem: (item, completed) => {
          buffered.push(item);
          answered = completed;
        },
        stopSignal: input.stopSignal,
      },
    );
    clearInterval(timer);
    flush();
    dispatch({ type: "runFinished", attempt, items: result.items });
    return result.items;
  } catch (error) {
    clearInterval(timer);
    flush();
    const message = toErrorMessage(error);
    // A dropped connection, a restart or a timeout leaves the outcome open; anything
    // else is the Host's or the client's own answer, shown with its reason.
    dispatch(
      isConnectionError(error)
        ? { type: "runLost", attempt, sent: input.sent, message }
        : { type: "runFailed", attempt, sent: input.sent, message },
    );
    return [];
  }
}

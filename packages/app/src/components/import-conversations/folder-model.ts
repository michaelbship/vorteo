import type { AgentImportHoldSnapshot } from "@getpaseo/protocol/messages";
import type {
  HostSourceFound,
  HostSourceImportInput,
  HostSourceImportItem,
  HostSourceImportResult,
} from "@getpaseo/client/internal/daemon-client";

/**
 * Bringing in Claude Code chats from a folder named on the host: what the screens decide, kept
 * apart from them so it can be tested. The daemon re-checks every choice; nothing here is trusted
 * by it.
 */

export type FolderConversation = Pick<
  HostSourceFound["conversations"][number],
  "id" | "sourceCwd" | "status" | "sizeBytes" | "title" | "lastActivityAt"
> &
  Partial<HostSourceFound["conversations"][number]>;

/** The owner's answer for one project in the copy. Empty or null means not answered. */
export interface ProjectChoice {
  sourceCwd: string;
  destination: string;
  providerId: string | null;
}

export interface Destination {
  sourceCwd: string;
  destination: string;
  providerId: string;
}

/** Only projects with both a folder and an account go to the host; nothing is filled in. */
export function chosenDestinations(choices: readonly ProjectChoice[]): Destination[] {
  return choices.flatMap((choice) => {
    const destination = choice.destination.trim();
    return destination && choice.providerId
      ? [{ sourceCwd: choice.sourceCwd, destination, providerId: choice.providerId }]
      : [];
  });
}

export interface CheckSummary {
  /** Chosen, ready, and with a destination. */
  coming: string[];
  /** Chosen and ready, but their project has no folder or account yet. */
  noDestination: string[];
  tooLarge: Array<{ id: string; sizeBytes: number }>;
  otherReasons: Array<{ id: string; reason: string }>;
  /** Coming, but written by a Claude Code version Vorteo has not measured. */
  untestedVersion: string[];
}

/** What the Check screen says before anything changes. */
export function checkSummary(
  conversations: readonly FolderConversation[],
  chosenIds: readonly string[],
  destinations: readonly Destination[],
): CheckSummary {
  const mapped = new Set(destinations.map((destination) => destination.sourceCwd));
  const byId = new Map(conversations.map((conversation) => [conversation.id, conversation]));
  const summary: CheckSummary = {
    coming: [],
    noDestination: [],
    tooLarge: [],
    otherReasons: [],
    untestedVersion: [],
  };
  for (const id of chosenIds) {
    const conversation = byId.get(id);
    if (!conversation) continue;
    if (conversation.status === "too_large") {
      summary.tooLarge.push({ id, sizeBytes: conversation.sizeBytes });
    } else if (conversation.status !== "ready") {
      summary.otherReasons.push({ id, reason: conversation.status });
    } else if (!mapped.has(conversation.sourceCwd)) {
      summary.noDestination.push(id);
    } else {
      summary.coming.push(id);
      if (conversation.versionTested === false) summary.untestedVersion.push(id);
    }
  }
  return summary;
}

export interface PlanSummary {
  /** Chats the dry run will bring in. */
  coming: string[];
  /** How many go to each account. */
  perAccount: Record<string, number>;
  /** Chats the dry run will not bring in, with the reason it gave. */
  notComing: Array<{ id: string; reason: string }>;
  /** What the copies leave out, added up by kind: only the conversation itself comes in. */
  leftOutKinds: Record<string, number>;
}

/** What the Check screen shows from the host's own dry run. */
export function planSummary(items: readonly HostSourceImportItem[]): PlanSummary {
  // No prototype: a kind or account named like an object's own key is counted like any other.
  const summary: PlanSummary = {
    coming: [],
    perAccount: Object.create(null),
    notComing: [],
    leftOutKinds: Object.create(null),
  };
  for (const item of items) {
    if (item.outcome !== "will_import") {
      summary.notComing.push({ id: item.id, reason: item.reason ?? item.outcome });
      continue;
    }
    summary.coming.push(item.id);
    if (item.providerId) {
      summary.perAccount[item.providerId] = (summary.perAccount[item.providerId] ?? 0) + 1;
    }
    for (const [kind, count] of Object.entries(item.leftOut ?? {})) {
      summary.leftOutKinds[kind] = (summary.leftOutKinds[kind] ?? 0) + count;
    }
  }
  return summary;
}

export interface ReviewedFolderImport {
  request: HostSourceImportInput;
  plan: PlanSummary;
}

export function requestForBringIn(reviewed: ReviewedFolderImport): HostSourceImportInput {
  const approved = new Set(reviewed.plan.coming);
  const conversationIds = reviewed.request.conversationIds.filter((id) => approved.has(id));
  return { ...reviewed.request, conversationIds, dryRun: false };
}

export interface ImportProblem {
  id: string;
  title: string | null;
  reason: string;
}

type FolderImportOutcome =
  | { kind: "refused"; code: string }
  | { kind: "finished"; problems: ImportProblem[] };

export function folderImportOutcome(run: HostSourceImportResult): FolderImportOutcome {
  if (run.code || run.error) return { kind: "refused", code: run.code ?? "failed" };
  const problems = run.items.filter(
    (item) => item.outcome === "failed" || item.outcome === "skipped",
  );
  return {
    kind: "finished",
    problems: problems.map(({ id, title, reason, outcome }) => ({
      id,
      title,
      reason: reason ?? outcome,
    })),
  };
}

type OmissionKind =
  | "otherBranch"
  | "thinking"
  | "images"
  | "attachments"
  | "hiddenMessages"
  | "toolDetails"
  | "settings"
  | "checkpoints"
  | "other";

const omissionKinds = new Map<string, OmissionKind>([
  ["off-path", "otherBranch"],
  ["block:thinking", "thinking"],
  ["block:redacted_thinking", "thinking"],
  ["block:image", "images"],
  ["attachment", "attachments"],
  ["block:document", "attachments"],
  ["message:placeholder", "hiddenMessages"],
  ["block:placeholder", "hiddenMessages"],
  ["user:meta", "hiddenMessages"],
  ["user:synthetic", "hiddenMessages"],
  ["assistant:meta", "hiddenMessages"],
  ["assistant:synthetic", "hiddenMessages"],
  ["user:nothing-shown", "hiddenMessages"],
  ["assistant:nothing-shown", "hiddenMessages"],
  ["user:not-kept", "hiddenMessages"],
  ["assistant:not-kept", "hiddenMessages"],
  ["tool-input:unknown-key", "toolDetails"],
  ["tool-input:hidden-text", "toolDetails"],
  ["permission-mode", "settings"],
  ["file-history-snapshot", "checkpoints"],
]);

export function omissionCounts(
  counts: Readonly<Record<string, number>>,
): Map<OmissionKind, number> {
  const grouped = new Map<OmissionKind, number>();
  for (const [kind, count] of Object.entries(counts)) {
    // A compaction summary is shown in the imported thread.
    if (kind === "user:compaction-summary-shown") continue;
    const label = omissionKinds.get(kind) ?? "other";
    grouped.set(label, (grouped.get(label) ?? 0) + count);
  }
  return grouped;
}

/** The one read the check needs: a thread's timeline tail, which carries the thread itself. */
export interface FolderVerifierClient {
  fetchAgentTimeline(
    agentId: string,
    options: { direction: "tail"; limit: number },
  ): Promise<{
    agent: {
      provider: string;
      cwd: string;
      persistence: { sessionId?: string; nativeHandle?: string } | null;
      importHold?: { since: string; liftedAt?: string; source?: string };
      currentModeId: string | null;
      archivedAt?: string | null;
    } | null;
    window: { maxSeq: number };
  }>;
}

export interface VerifiedThread {
  id: string;
  agentId: string;
  /** True only when the running daemon itself holds the thread as chosen. */
  confirmed: boolean;
  failed: string[];
}

/**
 * Asks the running daemon about every thread the import says it made, through its ordinary
 * read, and confirms only what the daemon itself holds: the thread, on the chosen account and
 * folder, holding the same chat, held in Always Ask, with history. The importer's own report
 * is not taken as proof.
 */
export async function verifyThroughDaemon(
  client: FolderVerifierClient,
  items: readonly HostSourceImportItem[],
): Promise<VerifiedThread[]> {
  const results: VerifiedThread[] = [];
  for (const item of items) {
    if (item.outcome !== "imported" || !item.agentId) continue;
    const failed: string[] = [];
    try {
      const { agent, window } = await client.fetchAgentTimeline(item.agentId, {
        direction: "tail",
        limit: 1,
      });
      if (!agent || agent.archivedAt) {
        failed.push("thread_exists");
      } else {
        const handle = agent.persistence;
        if (handle?.sessionId !== item.id && handle?.nativeHandle !== item.id) {
          failed.push("same_conversation");
        }
        if (agent.provider !== item.providerId) failed.push("chosen_account");
        if (agent.cwd !== item.destination) failed.push("chosen_folder");
        if (!agent.importHold || agent.importHold.liftedAt) failed.push("held");
        else if (agent.currentModeId !== null && agent.currentModeId !== "default") {
          failed.push("held");
        }
        if (window.maxSeq <= 0) failed.push("history");
      }
    } catch {
      failed.push("thread_exists");
    }
    results.push({ id: item.id, agentId: item.agentId, confirmed: failed.length === 0, failed });
  }
  return results;
}

/** A size in the words the Check screen uses. */
export function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${Math.round(bytes / (1024 * 1024))} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

interface HeldRefusalRow {
  kind:
    | "thread"
    | "schedule"
    | "worker"
    | "others"
    | "untitledThread"
    | "untitledSchedule"
    | "untitledWorker";
  from: string;
  count: number;
}

export function heldRefusalRows({
  supported,
  hold,
}: {
  supported: boolean;
  hold: AgentImportHoldSnapshot | undefined;
}): HeldRefusalRow[] {
  if (!supported || !hold || hold.liftedAt || !hold.refused) return [];
  return hold.refused.map(({ kind, from, count }) => {
    const name = from.replace(/[\r\n]+/g, " ").trim();
    switch (kind) {
      case "schedule":
        return { kind: name ? "schedule" : "untitledSchedule", from: name, count };
      case "worker":
        return { kind: name ? "worker" : "untitledWorker", from: name, count };
      case "others":
        return { kind, from: "", count };
      default:
        return { kind: name ? "thread" : "untitledThread", from: name, count };
    }
  });
}

import { PARENT_AGENT_ID_LABEL, PARENT_SERVER_ID_LABEL } from "@getpaseo/protocol/agent-labels";

import { ensureUnarchivedAgentLoaded } from "../../agent/agent-loading.js";
import type { AgentManagerEvent, ManagedAgent } from "../../agent/agent-manager.js";
import { prepareAgentMessage, projectAgentMessages } from "../../agent/agent-messages/index.js";
import { startAgentRun, waitForAgentRunStartWithTimeout } from "../../agent/agent-prompt.js";
import type { StoredAgentRecord } from "../../agent/agent-storage.js";
import {
  createAgentCommand,
  type CreateAgentCommandDependencies,
  type CreateAgentFromMcpInput,
} from "../../agent/create-agent/create.js";
import { cancelAgentRunCommand } from "../../agent/lifecycle-command.js";
import {
  NoRoomYetError,
  type Delivery,
  type ThreadHost,
  type ThreadMessage,
  type ThreadState,
  type TurnEnd,
} from "../ports/agent-step.js";
import { isNoRoomYet } from "./thread-host-room.js";

/** The run engine's view of the daemon's threads. */

export interface ThreadHostOptions {
  /** A parent with linked workers can start none unless the server id is here. */
  create: CreateAgentCommandDependencies & { serverId: string };
  /** A turn that went on in the session host through a restart and is not loaded here yet. */
  pendingAdoption(agentId: string): boolean;
}

/** The port refuses a thread that starts on the account to avoid, in case it is not honoured. */
type StepThreadInput = CreateAgentFromMcpInput & { avoidProvider?: string };

async function sayingNoRoom<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (!isNoRoomYet(error)) throw error;
    throw new NoRoomYetError(error instanceof Error ? error.message : String(error), {
      cause: error,
    });
  }
}

function hasLabels(record: StoredAgentRecord, labels: Record<string, string>): boolean {
  return Object.entries(labels).every(([name, value]) => record.labels[name] === value);
}

function holdOf(config: ManagedAgent["config"] | StoredAgentRecord["config"]): string | null {
  if (config?.usageLimitHold && !config.usageLimitHold.releasedAt) return "usage limit";
  return config?.quotaPausedAt ? "quota pause" : null;
}

export function createThreadHost({ create, pendingAdoption }: ThreadHostOptions): ThreadHost {
  const { agentManager, agentStorage, logger, serverId } = create;

  function load(agentId: string): Promise<ManagedAgent> {
    return ensureUnarchivedAgentLoaded(agentId, { agentManager, agentStorage, logger });
  }

  /** A worker this thread started wakes it when it is done. */
  function hasBusyWorker(agentId: string): boolean {
    return agentManager
      .listAgents()
      .some(
        (agent) =>
          agent.labels[PARENT_AGENT_ID_LABEL] === agentId && agentManager.hasInFlightRun(agent.id),
      );
  }

  async function send(message: ThreadMessage): Promise<Delivery> {
    const { agentId, fromAgentId, messageId, text } = message;
    // The envelope carries the message id in its text, so the id is still there when a provider
    // gives the history back after a restart.
    const { prompt } = prepareAgentMessage(
      text,
      { kind: "agent-message", agentId: fromAgentId, serverId },
      messageId,
    );
    const agent = await load(agentId);
    const [sentItem] = projectAgentMessages({ type: "user_message", text: String(prompt) });
    if (sentItem?.type !== "tool_call") throw new Error("A step message lost its envelope.");
    const rows = await agentManager.getTimelineRows(agentId);
    const wasSent = rows.some(
      ({ item }) => item.type === "tool_call" && item.callId === sentItem.callId,
    );
    if (wasSent) return "already";
    if (agentManager.hasInFlightRun(agentId) || agent.pendingPermissions.size > 0) return "busy";
    const { disposition } = await startAgentRun(agentManager, agentId, prompt, logger, {
      deferWhenBusy: true,
      runOptions: { origin: "agent", clientMessageId: messageId },
    });
    if (disposition !== "turn_started") return "busy";
    await waitForAgentRunStartWithTimeout(agentManager, agentId);
    return "sent";
  }

  async function look(agentId: string): Promise<ThreadState> {
    const record = await agentStorage.get(agentId);
    if (!record || record.archivedAt) return { kind: "gone" };
    if (agentManager.isRestartDraining()) return { kind: "held", why: "restart" };
    if (pendingAdoption(agentId) || agentManager.hasInFlightRun(agentId)) return { kind: "busy" };
    const live = agentManager.getAgent(agentId);
    if (live?.lifecycle === "running" || live?.lifecycle === "initializing") {
      return { kind: "busy" };
    }
    const hold = holdOf(live?.config ?? record.config);
    if (hold) return { kind: "held", why: hold };
    if (live?.pendingPermissions.size) return { kind: "held", why: "permission" };
    if (record.questions?.some((question) => question.status === "open")) {
      return { kind: "held", why: "open question" };
    }
    if (hasBusyWorker(agentId)) return { kind: "held", why: "worker" };
    // A provider that cannot tell says "unknown", and then a reminder is the only way on.
    if ((await agentManager.backgroundWork(agentId)) === "live") {
      return { kind: "held", why: "background work" };
    }
    return { kind: "idle" };
  }

  function turnEndOf(event: AgentManagerEvent): TurnEnd | null {
    if (event.type === "agent_removed") return "ended";
    if (event.type === "agent_state") {
      const isClosed = event.agent.lifecycle === "closed";
      return isClosed && !agentManager.isReleasingRuntime(event.agent.id) ? "ended" : null;
    }
    if (event.type !== "agent_stream") return null;
    switch (event.event.type) {
      case "turn_completed":
      case "turn_failed":
        return "ended";
      case "turn_canceled":
        return "stopped";
      default:
        return null;
    }
  }

  return {
    async findThread(labels) {
      const records = await agentStorage.list();
      return records.find((record) => hasLabels(record, labels))?.id ?? null;
    },

    createThread({ parentAgentId, profileId, title, directory, labels, avoidProvider }) {
      return sayingNoRoom(async () => {
        const parent = await load(parentAgentId);
        const input: StepThreadInput = {
          kind: "mcp",
          callerAgentId: parentAgentId,
          profileId,
          title,
          cwd: directory,
          workspaceId: parent.workspaceId,
          labels: { ...labels, [PARENT_SERVER_ID_LABEL]: serverId },
          notifyOnFinish: false,
          ...(avoidProvider === null ? {} : { avoidProvider }),
        };
        const { snapshot } = await createAgentCommand(create, input);
        return { agentId: snapshot.id, provider: snapshot.provider };
      });
    },

    deliver: (message) => sayingNoRoom(() => send(message)),

    async stopTurn(agentId) {
      const record = await agentStorage.get(agentId);
      if (!record || record.archivedAt) return;
      if (!agentManager.getAgent(agentId)) {
        if (!pendingAdoption(agentId)) return;
        await load(agentId);
      }
      await cancelAgentRunCommand({ agentManager, logger }, agentId);
    },

    look,

    watch(agentId, onTurnEnd) {
      return agentManager.subscribe(
        (event) => {
          const end = turnEndOf(event);
          if (end) onTurnEnd(end);
        },
        { agentId, replayState: false },
      );
    },
  };
}

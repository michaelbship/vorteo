import { z } from "zod";
import { AgentGoalStateSchema } from "@getpaseo/protocol/agent-goals";
import type { AgentManager } from "../agent-manager.js";
import type { PaseoToolDefinition } from "./types.js";

export function createPauseGoalTool(
  manager: Pick<AgentManager, "readAgentGoal" | "setAgentGoal">,
  callerAgentId?: string,
): PaseoToolDefinition {
  return {
    name: "pause_goal",
    title: "Pause your goal",
    description:
      "Pause automatic continuation of your own goal when the user asks to stop, pause, or hand off goal work (not a single command or approach change). " +
      "Call before acknowledging stop, including on auto-continuation after a stop request. " +
      "Saying you stopped does not pause it; the current turn stays available for a handoff.",
    inputSchema: z.object({}).strict(),
    outputSchema: { state: AgentGoalStateSchema },
    handler: async () => {
      if (!callerAgentId?.trim()) {
        throw new Error("An agent-scoped caller identity is required");
      }
      const current = await manager.readAgentGoal(callerAgentId);
      if (current.status !== "ready") {
        throw new Error("Could not confirm the current goal. Do not claim it is paused.");
      }
      const shouldPause =
        current.goal?.status === "active" ||
        current.goal?.status === "blocked" ||
        current.goal?.status === "paused";
      // Reassert an existing pause so the manager releases any message-queue
      // hold that would otherwise resume the goal when queued work finishes.
      const state = shouldPause
        ? await manager.setAgentGoal(callerAgentId, { status: "paused" })
        : current;
      const stillContinuable = state.goal?.status === "active" || state.goal?.status === "blocked";
      if (state.status !== "ready" || stillContinuable) {
        throw new Error("Goal pause could not be confirmed. Do not claim it is paused.");
      }
      return { content: [], structuredContent: { state } };
    },
  };
}

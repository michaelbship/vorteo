import { z } from "zod";
import { AgentGoalStateSchema } from "@getpaseo/protocol/agent-goals";
import type { AgentManager } from "../agent-manager.js";
import { ThreadGoalEditSchema } from "../agent-goal.js";
import type { PaseoToolDefinition } from "./types.js";

export function createThreadGoalTools(
  manager: Pick<AgentManager, "readAgentGoal" | "editOwnGoal">,
  callerAgentId?: string,
): PaseoToolDefinition[] {
  return [
    {
      name: "get_thread_goal",
      title: "Read your thread goal",
      description:
        "Read this thread's existing goal before editing it. Returns the native objective, status, usage, budget, edit revision and restart or queue hold. Does not create or replace a goal.",
      inputSchema: z.object({}).strict(),
      outputSchema: { state: AgentGoalStateSchema },
      handler: async () => {
        if (!callerAgentId?.trim()) {
          throw new Error("An agent-scoped caller identity is required");
        }
        return {
          content: [],
          structuredContent: { state: await manager.readAgentGoal(callerAgentId) },
        };
      },
    },
    {
      name: "update_thread_goal",
      title: "Update your thread goal",
      description:
        "Edit this thread's objective or status while preserving usage and budget. Call get_thread_goal first; copy its observed threadId, objective, status, createdAt, updatedAt, and tokenBudget into expectedGoal, plus state.editRevision into expectedRevision when present. Keep text plain for the owner. Revise only within the owner's authorized scope, resume an owner-paused goal only when the owner asks, and mark it complete only when achieved. Never raise budgets, bypass limits or holds, edit another thread, or revive completed goals; re-read on conflict.",
      inputSchema: ThreadGoalEditSchema,
      outputSchema: { state: AgentGoalStateSchema },
      handler: async (input) => {
        if (!callerAgentId?.trim()) {
          throw new Error("An agent-scoped caller identity is required");
        }
        return {
          content: [],
          structuredContent: {
            state: await manager.editOwnGoal(callerAgentId, ThreadGoalEditSchema.parse(input)),
          },
        };
      },
    },
  ];
}

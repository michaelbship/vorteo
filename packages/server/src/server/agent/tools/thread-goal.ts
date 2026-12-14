import { z } from "zod";
import { AgentGoalStateSchema } from "@getpaseo/protocol/agent-goals";
import type { AgentManager } from "../agent-manager.js";
import { ThreadGoalEditSchema } from "../agent-goal.js";
import type { PaseoToolDefinition } from "./types.js";

export function createThreadGoalTools(
  manager: Pick<AgentManager, "readThreadGoal" | "editOwnGoal">,
  callerAgentId?: string,
): PaseoToolDefinition[] {
  return [
    {
      name: "get_thread_goal",
      title: "Read your thread goal",
      description:
        "Read this thread's existing goal, usage, budget, revision and holds. If nativeCommand is present, the provider owns the goal (read-only here; usage/times read zero; tell the owner to type that command to change it).",
      inputSchema: z.object({}).strict(),
      outputSchema: {
        state: AgentGoalStateSchema,
        // Present when the provider keeps the goal itself: Vorteo can only read it.
        nativeCommand: z.string().optional(),
      },
      handler: async () => {
        if (!callerAgentId?.trim()) {
          throw new Error("An agent-scoped caller identity is required");
        }
        return {
          content: [],
          structuredContent: await manager.readThreadGoal(callerAgentId),
        };
      },
    },
    {
      name: "update_thread_goal",
      title: "Update your thread goal",
      description:
        "Edit this thread's goal within owner scope. Read get_thread_goal first and copy the observed fields into expectedGoal and editRevision into expectedRevision. Re-read on conflict. Preserve budgets and holds. Resume an owner pause only on request. Complete only when achieved.",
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

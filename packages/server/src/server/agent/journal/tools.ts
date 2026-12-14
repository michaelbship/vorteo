import { z } from "zod";
import { AppendJournalSchema } from "@getpaseo/protocol/agent-journal";
import type { AgentManager } from "../agent-manager.js";
import type { PaseoToolDefinition, PaseoToolResult } from "../tools/types.js";

const ReadJournalSchema = z.object({}).strict();
function result(value: unknown): PaseoToolResult {
  return { content: [{ type: "text", text: JSON.stringify(value) }], structuredContent: value };
}

export function createJournalTools(
  manager: Pick<AgentManager, "readJournal" | "appendJournal">,
  callerAgentId?: string,
): PaseoToolDefinition[] {
  return [
    {
      name: "get_journal",
      title: "Read your thread journal",
      description: "Read this thread's journal oldest first for historical context.",
      inputSchema: ReadJournalSchema,
      handler: async (input) => {
        if (!callerAgentId?.trim()) {
          throw new Error("An agent-scoped caller identity is required");
        }
        ReadJournalSchema.parse(input);
        return result({ entries: await manager.readJournal(callerAgentId) });
      },
    },
    {
      name: "append_journal",
      title: "Append to your thread journal",
      description:
        "Record a decision or verified progress. Use a fresh UUID entryId and repeat the same ID and contents on retry. Keep secrets out.",
      inputSchema: AppendJournalSchema,
      handler: async (input) => {
        if (!callerAgentId?.trim()) {
          throw new Error("An agent-scoped caller identity is required");
        }
        return result({
          entry: await manager.appendJournal(callerAgentId, AppendJournalSchema.parse(input)),
        });
      },
    },
  ];
}

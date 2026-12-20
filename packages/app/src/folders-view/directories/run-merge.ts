import type { MergePlan } from "./merge-plan";
import { DIRECTORY_WORDS as words } from "./words";

interface RefusedMove {
  agentId: string;
  message: string;
}

export interface MergeResult {
  moved: string[];
  refused: RefusedMove[];
}

interface RunMergeInput {
  plan: Extract<MergePlan, { kind: "plan" }>;
  moveAgent: (agentId: string, workspaceId: string) => Promise<void>;
  isConnected: () => boolean;
}

export async function runMerge(input: RunMergeInput): Promise<MergeResult> {
  const moved: MergeResult["moved"] = [];
  const refused: MergeResult["refused"] = [];
  const notMoved = new Set<string>();
  let stopped = false;
  for (const { agentId, to, startedBy } of input.plan.moves) {
    if (stopped || !input.isConnected()) {
      stopped = true;
      // Stop at a disconnect and report what was not attempted.
      refused.push({ agentId, message: words.stoppedDisconnected });
      notMoved.add(agentId);
      continue;
    }
    if (startedBy !== undefined && notMoved.has(startedBy)) {
      // A subagent stays with the thread that started it.
      refused.push({ agentId, message: words.starterNotMoved });
      notMoved.add(agentId);
      continue;
    }
    try {
      await input.moveAgent(agentId, to);
      moved.push(agentId);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      refused.push({ agentId, message });
      notMoved.add(agentId);
    }
  }
  return { moved, refused };
}

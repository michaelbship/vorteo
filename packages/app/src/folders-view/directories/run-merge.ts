import type { MergePlan } from "./merge-plan";

export interface MergeResult {
  moved: string[];
  refused: { agentId: string; message: string }[];
}

export async function runMerge(input: {
  plan: Extract<MergePlan, { kind: "plan" }>;
  moveAgent: (agentId: string, workspaceId: string) => Promise<void>;
}): Promise<MergeResult> {
  const moved: MergeResult["moved"] = [];
  const refused: MergeResult["refused"] = [];
  for (const { agentId, to } of input.plan.moves) {
    try {
      await input.moveAgent(agentId, to);
      moved.push(agentId);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      refused.push({ agentId, message });
    }
  }
  return { moved, refused };
}

import type { AgentProfile } from "../../src/agent-profile.js";
import type {
  ProviderAncestry,
  SharedProviderPreferences,
} from "../../src/provider-preferences.js";

/** Today's per-provider profiles, shaped like a real installation's saved settings. */
export const perProviderPreferences: SharedProviderPreferences = {
  version: 1,
  revision: 7,
  providers: {
    claude: {
      defaults: { modeId: "default" },
      preferredModels: [],
      preferredThinkingOptions: [],
      defaultWorkflowId: "planner",
      workflows: [
        {
          id: "planner",
          name: "Planner",
          provider: "claude",
          model: "claude-opus-5-5",
          thinkingOptionId: "high",
          modeId: "plan",
          instructions: "Plan before you build.",
          skillPolicy: { mode: "selected", skills: ["writing-plans"] },
          workerProfileIds: [
            "shared-workflow/claude-work/fast-worker",
            "shared-profile/codex/old-coder",
          ],
          maxWorkers: 3,
        },
        {
          id: "fast-worker",
          name: "Fast worker",
          provider: "claude",
          model: "claude-sonnet-5-5",
          thinkingOptionId: "low",
          featureValues: { fastMode: true },
        },
      ],
    },
    codex: {
      defaults: { modeId: "auto" },
      preferredModels: [],
      preferredThinkingOptions: [],
      defaultWorkflowId: "coder",
      workflows: [
        {
          id: "coder",
          name: "Coder",
          provider: "codex",
          model: "gpt-6.2-sol",
          thinkingOptionId: "medium",
          featureValues: { serviceTier: "fast" },
          uncappedWorkers: true,
        },
      ],
    },
    opencode: {
      defaults: {},
      preferredModels: [],
      preferredThinkingOptions: [],
      defaultWorkflowId: "scratch",
      workflows: [{ id: "scratch", name: "Scratch", provider: "opencode" }],
    },
  },
  workflowAliases: { codex: { "old-coder": "coder" } },
  legacyProfiles: {
    "planner-on-work-account": {
      provider: "claude-work",
      providerType: "claude",
      workflowId: "planner",
    },
  },
};

export const accounts: Record<string, ProviderAncestry> = {
  "claude-work": { extends: "claude" },
};

/** Daemon-local profiles, one of which the old thread below launched with. */
export const localProfiles: AgentProfile[] = [
  { id: "review-bot", name: "Reviewer", provider: "claude-work", model: "claude-opus-5-5" },
];

/** Profile ids that existing threads and callers recorded. */
export const oldThreadReferences = {
  accountQualified: "shared-workflow/claude-work/planner",
  legacyBinding: "planner-on-work-account",
  renamedWorkflow: "shared-profile/codex/old-coder",
  local: "review-bot",
} as const;

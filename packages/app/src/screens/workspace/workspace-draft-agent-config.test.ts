import { describe, expect, it } from "vitest";
import { materializeAgentProfile } from "@/agent-profiles/internal/materialize-profile";
import { resolveEffectiveComposerModelId } from "@/provider-selection/provider-selection";
import { buildWorkspaceDraftAgentConfig } from "./workspace-draft-agent-config";

describe("workspace-draft-agent-config", () => {
  it("builds chat-only config for workspace draft agents", () => {
    expect(
      buildWorkspaceDraftAgentConfig({
        provider: "codex",
        cwd: "/tmp/project",
        modeId: "auto",
        model: "gpt-5.4",
        thinkingOptionId: "high",
      }),
    ).toEqual({
      provider: "codex",
      cwd: "/tmp/project",
      modeId: "auto",
      model: "gpt-5.4",
      thinkingOptionId: "high",
    });
  });
});

it("lets the daemon resolve profile permissions instead of sending a stale draft override", () => {
  expect(
    buildWorkspaceDraftAgentConfig({
      provider: "codex",
      profileId: "p",
      cwd: "/repo",
      modeId: "full-access",
    }),
  ).toEqual({ provider: "codex", profileId: "p", cwd: "/repo" });
});

it("copies the catalog default into a new workspace launch even when the profile does not name a model", () => {
  const profile = materializeAgentProfile({ id: "review", name: "Review", provider: "codex" });
  const model = resolveEffectiveComposerModelId({
    provider: profile.provider,
    modelId: profile.modelId,
    modeId: profile.modeId,
    thinkingOptionId: profile.thinkingOptionId,
    modeOptions: [],
    availableModels: [
      {
        provider: profile.provider,
        id: "catalog-default",
        label: "Catalog default",
        isDefault: true,
      },
    ],
  });
  const payload = buildWorkspaceDraftAgentConfig({
    cwd: "/work",
    provider: profile.provider,
    profileId: profile.profileId,
    model: model || undefined,
  });
  expect(profile.modelId).toBe("");
  expect(payload.model).toBe("catalog-default");
});

it("carries the owner's account choice only when the owner pressed the account", () => {
  const base = { provider: "codex", cwd: "/repo" } as const;

  expect(buildWorkspaceDraftAgentConfig({ ...base, accountChosenByOwner: true })).toEqual({
    ...base,
    accountChosenByOwner: true,
  });
  expect(
    buildWorkspaceDraftAgentConfig({ ...base, accountChosenByOwner: false }),
  ).not.toHaveProperty("accountChosenByOwner");
  expect(buildWorkspaceDraftAgentConfig(base)).not.toHaveProperty("accountChosenByOwner");
});

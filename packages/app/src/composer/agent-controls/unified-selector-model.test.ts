import { manualSwitchProfile } from "@/profile-switch/manual-target";
import { describe, expect, it } from "vitest";
import type { AgentProfile } from "@getpaseo/protocol/messages";
import {
  buildUnifiedProfileRows,
  resolveCanonicalSelectedProfileId,
} from "./unified-selector-model";

describe("unified-selector-model", () => {
  it("resolves canonicalId from daemon snapshot before falling back to legacy client mapping", () => {
    expect(
      resolveCanonicalSelectedProfileId({
        storedProfileId: "shared-workflow/claude-work/planner",
        canonicalProfileId: "shared-profile/claude/planner",
      }),
    ).toBe("shared-profile/claude/planner");

    expect(
      resolveCanonicalSelectedProfileId({
        storedProfileId: "local-profile",
        canonicalProfileId: undefined,
      }),
    ).toBe("local-profile");
  });

  it("deduplicates profiles and highlights the canonicalId match without account columns", () => {
    const definitions: AgentProfile[] = [
      {
        id: "shared-profile/claude/planner",
        name: "Planner",
        provider: "claude",
        model: "claude-opus-4-6",
        thinkingOptionId: "high",
        modeId: "plan",
        models: [
          {
            provider: "claude",
            model: "claude-opus-4-6",
            thinkingOptionId: "high",
            modeId: "plan",
          },
          { provider: "claude", model: "claude-sonnet-4-5", thinkingOptionId: "medium" },
        ],
      },
      {
        id: "shared-profile/google/quick",
        name: "Quick chat",
        provider: "antigravity",
        model: "gemini-4-hydrogen",
        thinkingOptionId: "medium",
      },
    ];
    const rows = [
      {
        id: "shared-profile/claude/planner",
        provider: "claude",
        modelId: "claude-opus-4-6",
        name: "Planner",
        summary: "Opus",
        icon: "brain",
        color: "",
      },
      {
        id: "shared-profile/claude/planner",
        provider: "claude-home",
        modelId: "claude-opus-4-6",
        name: "Planner",
        summary: "Opus",
        icon: "brain",
        color: "",
      },
      {
        id: "shared-profile/google/quick",
        provider: "antigravity",
        modelId: "gemini-4-hydrogen",
        name: "Quick chat",
        summary: "Hydrogen",
        icon: "",
        color: "",
      },
    ];
    const unified = buildUnifiedProfileRows({
      rows,
      definitions,
      selectedProfileId: "shared-workflow/claude-work/planner",
      canonicalProfileId: "shared-profile/claude/planner",
    });
    expect(unified).toHaveLength(2);
    expect(unified[0]).toMatchObject({
      id: "shared-profile/claude/planner",
      active: true,
    });
    expect(unified[1]).toMatchObject({
      id: "shared-profile/google/quick",
      active: false,
    });
  });

  it("omits restricted profiles when the Host cannot enforce their Node policy", () => {
    const profile = {
      id: "chat",
      name: "Chat",
      provider: "codex",
      nodeAccess: { mode: "none" },
    } as const;
    const row = {
      id: profile.id,
      name: profile.name,
      provider: profile.provider,
      modelId: "",
      icon: "",
      color: "",
      summary: "",
    };
    const plain = { ...row, id: "plain" };
    expect(
      buildUnifiedProfileRows({
        rows: [row, plain],
        definitions: [profile],
        supportsNodeAccess: false,
      }).map(({ id }) => id),
    ).toEqual(["plain"]);
  });

  it("keeps Manual model and effort on a compatible account and omits both otherwise", () => {
    const targetAccount = {
      provider: "secondary",
      entry: { models: [{ id: "another-model" }] },
      model: "model",
      thinkingOptionId: "high",
    };
    expect(manualSwitchProfile({ ...targetAccount, sameFamily: true })).toMatchObject({
      model: "model",
      thinkingOptionId: "high",
    });
    const target = manualSwitchProfile({ ...targetAccount, sameFamily: false });
    expect(target.provider).toBe("secondary");
    expect(target.model).toBeUndefined();
    expect(target.thinkingOptionId).toBeUndefined();
  });
});

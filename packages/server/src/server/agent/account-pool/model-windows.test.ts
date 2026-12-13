import type { ProviderUsage } from "@getpaseo/protocol/messages";
import { describe, expect, it } from "vitest";
import {
  antigravityTargetGroup,
  claudeModelFamily,
  type QuotaBucketHooks,
  usageForLaunchModel,
} from "./model-windows.js";

function makeUsage(providerId: string, windows: ProviderUsage["windows"]): ProviderUsage {
  return {
    providerId,
    displayName: providerId,
    planLabel: null,
    status: "available",
    windows,
  };
}

describe("model-windows", () => {
  it("preserves existing claude and antigravity window scoping", () => {
    expect(claudeModelFamily("claude-opus-5-5")).toBe("opus");
    expect(antigravityTargetGroup("gemini-2.5-pro")).toBe("gemini");
    expect(antigravityTargetGroup("claude-opus-4-6")).toBe("third_party");
    expect(antigravityTargetGroup("gemini-pro-orchestrator-neon")).toBeNull();

    const claudeReading = makeUsage("claude", [
      { id: "5h", label: "5-hour", remainingPct: 80 },
      { id: "fable", label: "Fable", remainingPct: 0, claudeModelFamily: "fable" },
      { id: "opus", label: "Opus", remainingPct: 50, claudeModelFamily: "opus" },
    ]);
    expect(
      usageForLaunchModel(claudeReading, "claude", "claude-opus-5-5").windows.map((w) => w.id),
    ).toEqual(["5h", "opus"]);

    const agReading = makeUsage("antigravity", [
      { id: "shared", label: "Shared", remainingPct: 90 },
      { id: "gem", label: "Gemini", remainingPct: 100, antigravityModelGroup: "gemini" },
      { id: "3p", label: "Claude / GPT", remainingPct: 0, antigravityModelGroup: "third_party" },
    ]);
    expect(
      usageForLaunchModel(agReading, "antigravity", "gemini-2.5-pro").windows.map((w) => w.id),
    ).toEqual(["shared", "gem"]);
    expect(usageForLaunchModel(agReading, "antigravity", "gemini-pro-orchestrator")).toBe(
      agReading,
    );
  });

  it("filters custom provider windows via quotaBucketForModel and quotaBucketForWindow hooks", () => {
    const reading = makeUsage("custom-provider", [
      { id: "account", label: "Account", remainingPct: 75 },
      { id: "empty-bucket", label: "Shared Empty", remainingPct: 60 },
      { id: "fast-5h", label: "Fast Tier", remainingPct: 100 },
      { id: "slow-5h", label: "Slow Tier", remainingPct: 0 },
    ]);

    const hooks: QuotaBucketHooks = {
      quotaBucketForModel: (model) => {
        if (!model) return null;
        if (model.startsWith("fast-")) return "fast";
        if (model.startsWith("slow-")) return "slow";
        return null;
      },
      quotaBucketForWindow: ({ id }) => {
        if (id === "fast-5h") return "fast";
        if (id === "slow-5h") return "slow";
        if (id === "empty-bucket") return "";
        return null;
      },
    };

    expect(
      usageForLaunchModel(reading, "custom-provider", "fast-1", hooks).windows.map((w) => w.id),
    ).toEqual(["account", "empty-bucket", "fast-5h"]);
    expect(
      usageForLaunchModel(reading, "custom-provider", "slow-1", hooks).windows.map((w) => w.id),
    ).toEqual(["account", "empty-bucket", "slow-5h"]);

    // Unmapped model or missing hooks conservatively retain all windows.
    expect(usageForLaunchModel(reading, "custom-provider", "unknown-model", hooks)).toBe(reading);
    expect(usageForLaunchModel(reading, "custom-provider", "fast-1")).toBe(reading);
    expect(
      usageForLaunchModel(reading, "custom-provider", "fast-1", {
        quotaBucketForModel: hooks.quotaBucketForModel,
      }),
    ).toBe(reading);
  });

  it("keeps claude and antigravity built-in scoping intact even when hooks are supplied", () => {
    const customHooks: QuotaBucketHooks = {
      quotaBucketForModel: () => "custom",
      quotaBucketForWindow: () => "other",
    };
    const agReading = makeUsage("antigravity", [
      { id: "gem", label: "Gemini", remainingPct: 100, antigravityModelGroup: "gemini" },
      { id: "3p", label: "3P", remainingPct: 0, antigravityModelGroup: "third_party" },
    ]);
    expect(
      usageForLaunchModel(agReading, "antigravity", "gemini-2.5-pro", customHooks).windows.map(
        (w) => w.id,
      ),
    ).toEqual(["gem"]);
  });
});

import type { AgentModelDefinition } from "@getpaseo/protocol/agent-types";
import { describe, expect, it } from "vitest";
import { findModelByReference, impliedThinkingOptionId } from "./model-catalog";

describe("findModelByReference", () => {
  it("prefers an exact model id over another model's alias", () => {
    const models: AgentModelDefinition[] = [
      {
        provider: "claude",
        id: "canonical-model",
        label: "Canonical model",
        aliases: ["gateway-model"],
      },
      {
        provider: "claude",
        id: "gateway-model",
        label: "Exact gateway model",
      },
    ];

    expect(findModelByReference(models, "gateway-model")?.label).toBe("Exact gateway model");
  });
});

describe("impliedThinkingOptionId", () => {
  it("extracts legacy effort suffixes only for Antigravity models and legacy levels", () => {
    const antigravityModel: AgentModelDefinition = {
      provider: "antigravity",
      id: "gemini-4-neon",
      label: "Gemini 4 Neon",
      aliases: ["gemini-4-neon-xhigh", "gemini-4-neon-custom"],
      thinkingOptions: [
        { id: "high", label: "High" },
        { id: "xhigh", label: "Extra high" },
        { id: "custom", label: "Custom" },
      ],
    };
    const otherModel: AgentModelDefinition = {
      provider: "other-plugin",
      id: "alpha",
      label: "Alpha",
      aliases: ["alpha-high"],
      thinkingOptions: [
        { id: "low", label: "Low" },
        { id: "high", label: "High" },
      ],
    };

    expect(impliedThinkingOptionId(antigravityModel, "gemini-4-neon-xhigh")).toBe("xhigh");
    expect(impliedThinkingOptionId(antigravityModel, "gemini-4-neon-custom")).toBeNull();
    expect(impliedThinkingOptionId(otherModel, "alpha-high")).toBeNull();
  });
});

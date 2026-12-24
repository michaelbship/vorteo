import { describe, expect, it } from "vitest";
import type { UnifiedProviderCatalog } from "./unified-model-picker-model";
import {
  linkedProfiles,
  effortSelectOptions,
  providerDisplay,
  filterCatalogModels,
} from "./profiles-flow-model";

const CATALOGS: readonly UnifiedProviderCatalog[] = [
  {
    provider: "claude",
    label: "Claude",
    isGateway: false,
    models: [
      {
        provider: "claude",
        id: "claude-sonnet-4-6",
        label: "Sonnet 4.6",
        thinkingOptions: [
          { id: "medium", label: "Medium" },
          { id: "high", label: "High" },
        ],
      },
      {
        provider: "claude",
        id: "claude-haiku-4-5",
        label: "Haiku 4.5",
        thinkingOptions: [{ id: "low", label: "Low" }],
      },
    ],
    modes: [
      { id: "plan", label: "Plan" },
      { id: "auto", label: "Auto" },
    ],
  },
  {
    provider: "gateway-openrouter",
    label: "OpenRouter",
    isGateway: true,
    models: [
      {
        provider: "gateway-openrouter",
        id: "claude-sonnet-4-6",
        label: "Sonnet 4.6",
        thinkingOptions: [{ id: "high", label: "High" }],
      },
    ],
    modes: [{ id: "auto", label: "Auto" }],
  },
];

describe("profiles-flow-model", () => {
  it("recognizes old references before attempting a delete without unlink support", () => {
    const planner = { id: "planner", name: "Site Planner", provider: "claude" };
    const reviewer = {
      id: "review",
      name: "Reviewer",
      provider: "claude",
      workerProfileIds: ["prior"],
    };
    expect(
      linkedProfiles(
        {
          version: 2,
          profiles: [planner, reviewer],
          defaultProfileId: null,
          aliases: { prior: planner.id },
        },
        planner,
      ),
    ).toEqual([reviewer.name]);
  });

  it("keeps gateways distinct and scopes effort to the chosen model", () => {
    const match = filterCatalogModels(CATALOGS[0]!.models, "4 sonnet");
    expect(match).toHaveLength(1);
    expect(providerDisplay(CATALOGS, "gateway-openrouter")).not.toEqual(
      providerDisplay(CATALOGS, "claude"),
    );
    expect(effortSelectOptions(match[0]).map((option) => option.value)).toEqual([
      "",
      "medium",
      "high",
    ]);
  });
});

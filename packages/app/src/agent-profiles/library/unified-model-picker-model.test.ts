import { describe, expect, it } from "vitest";
import { profileModels, type ProfileLibrary } from "@getpaseo/protocol/agent-profile";
import type { ProviderSnapshotEntry } from "@getpaseo/protocol/agent-types";
import {
  buildUnifiedProviderCatalogs,
  createUnifiedProfile,
  resolveCatalogEntryForProvider,
  validateUnifiedNewProfile,
} from "./unified-model-picker-model";

const MULTI_ACCOUNT_ENTRIES: ProviderSnapshotEntry[] = [
  {
    provider: "claude",
    status: "unavailable",
    enabled: false,
    label: "Claude",
    models: [],
    modes: [],
  },
  {
    provider: "gateway-account-litellm",
    status: "ready",
    enabled: true,
    label: "LiteLLM Gateway",
    models: [{ provider: "gateway-account-litellm", id: "minimax-m2.5", label: "MiniMax M2.5" }],
    modes: [{ id: "bypassPermissions", label: "Bypass" }],
  },
  {
    provider: "claude-account-work",
    status: "ready",
    enabled: true,
    label: "Claude Work",
    models: [
      {
        provider: "claude-account-work",
        id: "claude-opus-4-6",
        label: "Claude Opus 4.6",
        thinkingOptions: [
          { id: "medium", label: "Medium" },
          { id: "high", label: "High" },
        ],
      },
      { provider: "claude-account-work", id: "claude-sonnet-4-6", label: "Claude Sonnet 4.6" },
    ],
    modes: [
      { id: "default", label: "Default" },
      { id: "bypassPermissions", label: "Bypass" },
    ],
  },
  {
    provider: "codex",
    status: "unavailable",
    enabled: false,
    label: "Codex",
    models: [],
    modes: [],
  },
  {
    provider: "codex-account-main",
    status: "ready",
    enabled: true,
    label: "Codex Main",
    models: [
      {
        provider: "codex-account-main",
        id: "gpt-5.4",
        label: "GPT-5.4",
        thinkingOptions: [{ id: "high", label: "High" }],
      },
    ],
    modes: [{ id: "full-access", label: "Full access" }],
  },
];

const typeOf = (provider: string) => {
  if (provider.startsWith("claude-") || provider.startsWith("gateway-account-")) return "claude";
  if (provider.startsWith("codex-")) return "codex";
  return provider;
};

describe("unified-model-picker-model", () => {
  it("resolves active multi-account catalogs without disabled base entries or gateway shadowing", () => {
    const claude = resolveCatalogEntryForProvider(MULTI_ACCOUNT_ENTRIES, "claude", typeOf);
    expect(claude?.provider).toBe("claude-account-work");
    expect(claude?.models?.map((m) => m.id)).toEqual(["claude-opus-4-6", "claude-sonnet-4-6"]);

    const codex = resolveCatalogEntryForProvider(MULTI_ACCOUNT_ENTRIES, "codex", typeOf);
    expect(codex?.provider).toBe("codex-account-main");

    const gateway = resolveCatalogEntryForProvider(
      MULTI_ACCOUNT_ENTRIES,
      "gateway-account-litellm",
      typeOf,
    );
    expect(gateway?.provider).toBe("gateway-account-litellm");
  });

  it("keeps gateways separate from subscription providers in the catalog", () => {
    const catalogs = buildUnifiedProviderCatalogs(MULTI_ACCOUNT_ENTRIES, typeOf);
    expect(
      catalogs.map((c) => ({ provider: c.provider, label: c.label, isGateway: c.isGateway })),
    ).toEqual([
      { provider: "gateway-account-litellm", label: "LiteLLM Gateway", isGateway: true },
      { provider: "claude", label: "Claude", isGateway: false },
      { provider: "codex", label: "Codex", isGateway: false },
    ]);
  });

  it("creates a unified multi-provider profile without a provider-type gate and validates edge cases", () => {
    const emptyLibrary: ProfileLibrary = {
      version: 2,
      revision: 1,
      profiles: [],
      defaultProfileId: null,
      aliases: {},
    };

    expect(
      validateUnifiedNewProfile({
        name: "  ",
        models: [{ provider: "claude", model: "claude-opus-4-6" }],
      }),
    ).toEqual({
      ok: false,
      reason: "Give this profile a name.",
    });
    expect(validateUnifiedNewProfile({ name: "Estimator", models: [] })).toEqual({
      ok: false,
      reason: "Add at least one model to this profile.",
    });
    expect(
      validateUnifiedNewProfile({
        name: "Gateway Only",
        models: [{ provider: "gateway-account-litellm", model: "minimax-m2.5" }],
      }),
    ).toMatchObject({ ok: false });

    const created = createUnifiedProfile(emptyLibrary, "estimator", {
      name: "  Site Estimator  ",
      notes: "Framing takeoffs and permits",
      instructions: "Check dimensions twice.",
      models: [
        { provider: "gateway-account-litellm", model: "minimax-m2.5" },
        { provider: "codex", model: "gpt-5.4", thinkingOptionId: "high", modeId: "full-access" },
        { provider: "claude", model: "claude-opus-4-6", thinkingOptionId: "medium" },
      ],
    });
    // Derives shared ID from the first non-gateway anchor ("codex") while preserving fallback order.
    expect(created.id).toBe("shared-profile/codex/estimator");
    expect(created.library.defaultProfileId).toBe(created.id);
    const saved = created.library.profiles[0]!;
    expect(saved.name).toBe("Site Estimator");
    expect(saved.instructions).toBe("Check dimensions twice.");
    expect(profileModels(saved).map((m) => `${m.provider}:${m.model}`)).toEqual([
      "gateway-account-litellm:minimax-m2.5",
      "codex:gpt-5.4",
      "claude:claude-opus-4-6",
    ]);
  });
});

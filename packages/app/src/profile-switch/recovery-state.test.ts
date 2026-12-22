import { describe, expect, it } from "vitest";
import { MutableDaemonConfigSchema } from "@getpaseo/protocol/messages";
import { SharedProviderPreferencesSchema } from "@getpaseo/protocol/provider-preferences";
import { loadErrorRecovery, resolveProviderRecoveryState } from "./recovery-state";

const disabledAccount = "codex-work-original";
const firstPeer = "codex-work-first";
const preferredPeer = "codex-work-preferred";
const planner = { id: "shared-profile/codex/plan", provider: "codex", name: "Planner" };
const defaults = {
  id: "shared-profile/codex/default",
  provider: "codex",
  name: "Default",
  isDefault: true,
};

const config = MutableDaemonConfigSchema.parse({
  mcp: { injectIntoAgents: true },
  providers: {
    [disabledAccount]: { extends: "codex", enabled: false, label: "Original account" },
    [firstPeer]: { extends: "codex", enabled: true, label: "First account" },
    [preferredPeer]: { extends: "codex", enabled: true, label: "Preferred account" },
  },
  sharedProviderPreferences: SharedProviderPreferencesSchema.parse({
    version: 1,
    revision: 0,
    defaultProvider: preferredPeer,
    providers: {},
    legacyProfiles: {
      "old-plan": { provider: disabledAccount, providerType: "codex", workflowId: "plan" },
    },
  }),
});

describe("resolveProviderRecoveryState", () => {
  it("diagnoses a disabled account and finds its saved shared profile on the preferred ready peer", () => {
    expect(
      resolveProviderRecoveryState({
        provider: disabledAccount,
        profile: { id: "old-plan", name: "Thread Planner" },
        model: "known-model",
        daemonConfig: config,
        profiles: [defaults, planner],
        providerEntries: [
          { provider: disabledAccount, label: "Catalog name", status: "ready", enabled: true },
        ],
        isLoadingProviders: false,
        availableProviders: [firstPeer, preferredPeer, "claude"],
      }),
    ).toMatchObject({
      reason: "disabled",
      accountLabel: "Catalog name",
      providerFamily: "codex",
      previousSummary: "Thread Planner · known-model",
      hasAnyReadyAccount: true,
      isCatalogSettling: false,
      recommendedSwitch: {
        profileId: planner.id,
        profileName: "Planner",
        targetProvider: preferredPeer,
        targetAccountLabel: "Preferred account",
      },
      canOpenAccountSettings: true,
      settingsRoute: "/settings/accounts/codex",
    });
  });

  it("falls back to a compatible default on a ready peer when the preferred account is unavailable", () => {
    expect(
      resolveProviderRecoveryState({
        provider: disabledAccount,
        profile: { id: "retired-profile", name: "Retired profile" },
        daemonConfig: config,
        profiles: [{ ...planner, provider: disabledAccount }, defaults],
        isLoadingProviders: false,
        availableProviders: ["claude", firstPeer],
      }),
    ).toMatchObject({
      reason: "disabled",
      accountLabel: "Original account",
      recommendedSwitch: { profileId: defaults.id, targetProvider: firstPeer },
    });
  });

  it("reports a readiness failure without recommending an account in another family", () => {
    expect(
      resolveProviderRecoveryState({
        provider: preferredPeer,
        daemonConfig: config,
        lastError: `Provider '${preferredPeer}' is not available: Older sign-in attempt`,
        providerEntries: [
          {
            provider: preferredPeer,
            enabled: true,
            status: "unavailable",
            error: "Sign-in expired\nAdditional diagnostics",
            label: "Preferred account",
          },
        ],
        profiles: [{ id: "default", provider: "claude", name: "Other family", isDefault: true }],
        isLoadingProviders: false,
        availableProviders: ["claude"],
      }),
    ).toMatchObject({
      reason: "not_ready",
      accountLabel: "Preferred account",
      detail: "Sign-in expired",
      recommendedSwitch: null,
      canOpenAccountSettings: true,
    });
  });

  it("distinguishes an unsettled catalog from a settled host with no ready accounts", () => {
    const input = { provider: "claude", availableProviders: [] };
    expect(resolveProviderRecoveryState({ ...input, isLoadingProviders: true })).toMatchObject({
      reason: "loading",
      hasAnyReadyAccount: false,
      isCatalogSettling: true,
    });
    expect(
      resolveProviderRecoveryState({
        ...input,
        isLoadingProviders: false,
        providerEntries: [{ provider: "claude", enabled: true, status: "loading" }],
      }),
    ).toMatchObject({
      reason: "not_ready",
      hasAnyReadyAccount: false,
      isCatalogSettling: true,
    });
    expect(
      resolveProviderRecoveryState({
        ...input,
        daemonConfig: config,
        provider: disabledAccount,
        isLoadingProviders: false,
      }),
    ).toMatchObject({
      reason: "disabled",
      hasAnyReadyAccount: false,
      isCatalogSettling: false,
      canOpenAccountSettings: true,
    });
  });

  it("recognizes a deleted sign-in even when a stale catalog still lists it", () => {
    expect(
      resolveProviderRecoveryState({
        provider: disabledAccount,
        daemonConfig: {
          ...config,
          providers: {
            ...config.providers,
            [disabledAccount]: { extends: "codex", removed: true, enabled: false },
          },
        },
        providerEntries: [{ provider: disabledAccount, enabled: true, status: "ready" }],
        isLoadingProviders: false,
        availableProviders: [firstPeer],
      }),
    ).toMatchObject({
      reason: "unconfigured",
      diagnosis: "unconfigured",
      canOpenAccountSettings: false,
    });
  });

  it("shows a ready account as still being checked while the thread remains flagged", () => {
    expect(
      resolveProviderRecoveryState({
        provider: preferredPeer,
        daemonConfig: config,
        providerEntries: [{ provider: preferredPeer, enabled: true, status: "ready" }],
        isLoadingProviders: false,
        availableProviders: [preferredPeer],
      }),
    ).toMatchObject({
      reason: "loading",
      diagnosis: "loading",
      isCatalogSettling: true,
    });
  });

  it("offers account recovery when enabled accounts are signed out", () => {
    const state = resolveProviderRecoveryState({
      provider: preferredPeer,
      providerEntries: [{ provider: preferredPeer, enabled: true, status: "unavailable" }],
      isLoadingProviders: false,
      availableProviders: [],
      lastError: "An unrelated error from an earlier turn",
    });
    expect(state).toMatchObject({ reason: "not_ready", diagnosis: "noAccounts", detail: null });
  });

  it("can diagnose a removed account from a load error without exposing its ID in the label", () => {
    expect(
      resolveProviderRecoveryState({
        errorMessage: "Agent thread refers to an error: unrelated",
        availableProviders: ["claude"],
        isLoadingProviders: false,
      }).providerFamily,
    ).toBeNull();
    expect(
      resolveProviderRecoveryState({
        errorMessage:
          "Agent thread references unavailable provider 'codex-work-removed': Account removed",
        availableProviders: ["claude"],
        isLoadingProviders: false,
      }),
    ).toMatchObject({
      reason: "unconfigured",
      providerFamily: null,
      accountLabel: null,
      detail: "Account removed",
      recommendedSwitch: null,
      canOpenAccountSettings: false,
      settingsRoute: "/settings/accounts",
    });
  });
});

describe("loadErrorRecovery", () => {
  it.each([
    ["Agent references unavailable provider 'codex-work-original'", true, "account"],
    ["Provider codex-work-original is disabled", true, "account"],
    ["The original transcript could not be read", true, "profile"],
    ["The original transcript could not be read", false, "none"],
  ] as const)("%s (recovery %s) offers %s", (message, canRecover, expected) => {
    expect(loadErrorRecovery({ message, canRecover, agentId: "agent-1" })).toBe(expected);
  });

  it("offers nothing without a thread to recover", () => {
    expect(loadErrorRecovery({ message: "Provider codex is disabled", canRecover: true })).toBe(
      "none",
    );
  });
});

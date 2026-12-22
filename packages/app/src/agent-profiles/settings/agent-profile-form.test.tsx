// @vitest-environment jsdom
import type { ProviderSnapshotEntry } from "@getpaseo/protocol/agent-types";
import { cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { openAgentProfileForm } from "../internal/profile-form-model";
import { AgentProfileForm } from "./agent-profile-form";

vi.mock("react-native", () => ({
  Platform: {
    OS: "web",
    select: (options: Record<string, unknown>) => options.web ?? options.default,
  },
  StyleSheet: { create: (styles: unknown) => styles },
  View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  Text: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));
vi.mock("@/constants/platform", () => ({ isWeb: true }));
vi.mock("@/styles/settings", () => ({
  settingsStyles: { sectionHeaderTitle: {} },
}));
vi.mock("@/components/ui/scroll-view", () => ({
  ScrollView: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock("@/components/settings/advanced-group", () => ({
  SettingsAdvancedGroup: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock("@/components/ui/switch", () => ({ Switch: () => null }));
vi.mock("@/components/ui/form-field", () => ({
  Field: ({ children, testID }: { children: ReactNode; testID?: string }) => (
    <div data-testid={testID}>{children}</div>
  ),
  FormTextInput: () => <input />,
}));
vi.mock("@/components/ui/select-field", () => ({
  SelectField: ({
    testID,
    label,
    selectedDisplay,
    placeholder,
    options,
  }: {
    testID?: string;
    label: string;
    selectedDisplay?: { label: string } | null;
    placeholder?: string;
    options: readonly { value: string; label: string }[];
  }) => (
    <div data-testid={testID}>
      <span>{label}</span>
      <span data-testid={testID ? `${testID}-display` : undefined}>
        {selectedDisplay?.label ?? placeholder ?? ""}
      </span>
      <span data-testid={testID ? `${testID}-options` : undefined}>
        {options.map((option) => option.label).join(",")}
      </span>
    </div>
  ),
}));
vi.mock("./agent-profile-skills-row", () => ({ AgentProfileSkillsRow: () => null }));
vi.mock("./agent-profile-appearance-field", () => ({ AgentProfileAppearanceField: () => null }));
vi.mock("./profile-node-access-field", () => ({ ProfileNodeAccessField: () => null }));
vi.mock("./preferred-choices-field", () => ({ PreferredChoicesField: () => null }));
vi.mock("../internal/use-profile-form-inputs", () => ({
  useAgentProfileFormCatalog: () => {},
  useAgentProfileFormFeatures: () => {},
}));
vi.mock("../internal/use-agent-profiles", () => ({
  useAgentProfiles: () => ({ profiles: [], legacyProfiles: [] }),
}));
vi.mock("@/hooks/use-providers-snapshot", () => ({
  useProvidersSnapshot: () => ({ entries: [] }),
}));
vi.mock("@/hooks/use-daemon-config", () => ({
  useDaemonConfig: () => ({ config: null }),
}));
vi.mock("@/runtime/host-features", () => ({
  useHostFeature: () => false,
}));
vi.mock("@/execution-installation/policy", () => ({
  readExecutionInstallation: () => null,
}));

const ANTIGRAVITY: ProviderSnapshotEntry = {
  provider: "antigravity",
  status: "ready",
  enabled: true,
  label: "Antigravity",
  modes: [{ id: "full-access", label: "Full access" }],
  models: [
    {
      provider: "antigravity",
      id: "gemini-4-neon",
      label: "Gemini 4 Neon",
      isDefault: true,
      aliases: ["gemini-4-neon-high"],
      thinkingOptions: [
        { id: "low", label: "Low" },
        { id: "high", label: "High" },
      ],
      defaultThinkingOptionId: "high",
    },
    {
      provider: "antigravity",
      id: "gemini-pro-orchestrator-neon",
      label: "Orchestrator (Neon)",
      thinkingOptions: [],
    },
  ],
};

afterEach(cleanup);

it("omits the Thinking field when a fixed-budget model has no thinking options", () => {
  const model = openAgentProfileForm({
    mode: "edit",
    profile: {
      id: "orchestrator-neon",
      name: "Orchestrator",
      provider: "antigravity",
      model: "gemini-pro-orchestrator-neon",
    },
  });
  model.applyProviderCatalog([ANTIGRAVITY]);

  render(
    <AgentProfileForm
      serverId="host"
      profileId="orchestrator-neon"
      model={model}
      state={model.getState()}
      ownerLocked={false}
    />,
  );

  expect(screen.queryByTestId("agent-profile-thinking-field")).toBeNull();
  expect(screen.getByTestId("agent-profile-model-field-display").textContent).toBe(
    "Orchestrator (Neon)",
  );
});

it("renders Thinking and resolves legacy model aliases through selectedDisplay", () => {
  const model = openAgentProfileForm({
    mode: "edit",
    profile: {
      id: "neon-high",
      name: "Neon High",
      provider: "antigravity",
      model: "gemini-4-neon-high",
      thinkingOptionId: "high",
    },
  });
  model.applyProviderCatalog([ANTIGRAVITY]);

  render(
    <AgentProfileForm
      serverId="host"
      profileId="neon-high"
      model={model}
      state={model.getState()}
      ownerLocked={false}
    />,
  );

  expect(screen.getByTestId("agent-profile-thinking-field")).toBeTruthy();
  expect(screen.getByTestId("agent-profile-thinking-field-display").textContent).toBe("High");
  expect(screen.getByTestId("agent-profile-model-field-display").textContent).toBe("Gemini 4 Neon");
});

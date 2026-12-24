import { expect, it } from "vitest";
import type { AgentProfile } from "@getpaseo/protocol/messages";
import type { ProviderSnapshotEntry } from "@getpaseo/protocol/agent-types";
import { sharedProfileId, sharedWorkflowProfileId } from "@getpaseo/protocol/provider-preferences";
import { workerChoices, workerTeamChoices } from "./worker-choices";

const providers = {
  "claude-one": { extends: "claude" },
  "codex-one": { extends: "codex" },
  "codex-two": { extends: "codex" },
};
const entries: ProviderSnapshotEntry[] = Object.keys(providers).map((provider) => ({
  provider,
  label: provider,
  enabled: true,
  status: "ready",
  models: [{ provider, id: "model", label: "Model" }],
}));
const profiles: AgentProfile[] = entries.map(({ provider }) => ({
  id: sharedWorkflowProfileId(provider, "worker"),
  provider,
  name: "Worker",
  model: "model",
}));
const input = {
  profiles,
  entries,
  providers,
  supervisor: { id: "supervisor", provider: "claude-one" },
  selectedWorkerId: "",
};

it("offers every eligible worker profile, whatever account it was saved on", () => {
  const choices = workerChoices(input);
  expect(choices.profiles.map((option) => option.value)).toEqual(
    profiles.map((profile) => profile.id),
  );
});

it("resolves a saved cross-provider worker without changing its account", () => {
  const choices = workerChoices({ ...input, selectedWorkerId: profiles[1].id });
  expect(choices.selectedWorkerId).toBe(profiles[1].id);
  expect(choices.profileDisplay.label).toBe("Worker");
  expect(choices.unavailable).toBe(false);
});

it("excludes self references, nested teams, unavailable models and excluded environments", () => {
  const candidates = [
    { ...profiles[0], id: sharedWorkflowProfileId("claude-one", "supervisor") },
    { ...profiles[1], workerProfileId: "nested" },
    { ...profiles[2], model: "missing" },
    { ...profiles[2], id: "excluded", excludedEnvironments: ["host" as const] },
  ];
  expect(workerChoices({ ...input, profiles: candidates, environment: "host" }).profiles).toEqual(
    [],
  );
});

it("preserves an unavailable saved worker instead of displaying No workers", () => {
  const choices = workerChoices({ ...input, selectedWorkerId: "removed" });
  expect(choices.profileDisplay.label).not.toBe("No workers");
  expect(choices.profileDisplay.description).toBe("removed");
  expect(choices.unavailable).toBe(true);
});

it("does not offer disabled accounts or models that cannot be selected", () => {
  const unavailable = entries.map((entry, index) =>
    index === 0
      ? Object.assign({}, entry, { enabled: false })
      : Object.assign({}, entry, {
          models: entry.models!.map((model) => Object.assign({}, model, { isSelectable: false })),
        }),
  );
  expect(workerChoices({ ...input, entries: unavailable }).profiles).toEqual([]);
});

it("displays the runtime's local binding for an unchanged installation worker reference", () => {
  const canonical = "shared-workflow/installation-codex/worker";
  const supervisor = {
    id: sharedWorkflowProfileId("claude-one", "supervisor"),
    provider: "claude-one",
    name: "Supervisor",
    workerProfileId: profiles[2].id,
  };
  const choices = workerChoices({
    ...input,
    profiles: [...profiles, supervisor],
    selectedWorkerId: canonical,
    originalWorkerId: canonical,
  });
  expect(choices.selectedWorkerId).toBe(profiles[2].id);
  expect(choices.unavailable).toBe(false);
  const changed = workerChoices({
    ...input,
    profiles: [...profiles, supervisor],
    selectedWorkerId: profiles[1].id,
    originalWorkerId: canonical,
  });
  expect(changed.selectedWorkerId).toBe(profiles[1].id);
});

it("offers one portable team choice per eligible profile and retains unavailable selections", () => {
  const nested = {
    ...profiles[2],
    id: sharedWorkflowProfileId("codex-two", "nested"),
    workerProfileIds: ["worker"],
  };
  const options = workerTeamChoices(
    { ...input, profiles: [...profiles, nested] },
    { version: 1, revision: 1, providers: {}, legacyProfiles: {} },
    ["removed"],
  );
  expect(options.map((option) => option.value)).toEqual([
    sharedProfileId("claude", "worker"),
    sharedProfileId("codex", "worker"),
    "removed",
  ]);
});

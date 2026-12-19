import { describe, expect, it } from "vitest";
import {
  AgentProfileSchema,
  ProfileNodeAccessSchema,
  normalizeProfileNodeAccess,
  resolveProfileNodeAccess,
} from "./agent-profile.js";
import { AgentProfileLaunchSchema, AgentProfileSchema as WireProfileSchema } from "./messages.js";
import { migrateToProfileLibrary } from "./profile-library-migration.js";

describe("profile schema compatibility", () => {
  it("preserves Vorton launch settings through the extracted and wire schemas", () => {
    const profile = {
      id: "supervisor",
      name: "Supervisor",
      nickname: "Lead",
      provider: "codex-work",
      instructions: "Review the worker's changes before finishing.",
      isDefault: true,
      workerProfileId: "local-worker",
      maxWorkers: 3,
      quotaReservePolicy: { kind: "protected", cruisePct: 25, redlinePct: 10 },
    };
    const worker = { id: "local-worker", name: "Worker", provider: "pi" };

    expect(AgentProfileSchema.parse(profile)).toEqual(profile);
    expect(WireProfileSchema.parse(profile)).toEqual(profile);
    expect(AgentProfileLaunchSchema.parse({ profile, worker })).toEqual({ profile, worker });
  });

  it("continues accepting profiles without Vorton fields", () => {
    const profile = { id: "standard", name: "Standard", provider: "claude" };
    expect(AgentProfileSchema.parse(profile)).toEqual(profile);
  });

  it("keeps frozen team members and distinguishes omission from clearing", () => {
    const profile = { id: "team", name: "Team", provider: "codex" };
    const workers = [
      { id: "one", name: "One", provider: "codex-work" },
      { id: "two", name: "Two", provider: "claude" },
    ];
    const team = { ...profile, workerProfileIds: workers.map((worker) => worker.id) };
    expect(AgentProfileLaunchSchema.parse({ profile: team, workers })).toEqual({
      profile: team,
      workers,
    });
    expect(WireProfileSchema.parse({ ...profile, workerProfileIds: [] }).workerProfileIds).toEqual(
      [],
    );
    expect(WireProfileSchema.parse(profile).workerProfileIds).toBeUndefined();
  });
});

it("uses an explicit uncapped flag without changing finite or omitted limits", () => {
  const base = { id: "team", name: "Team", provider: "codex" };
  expect(AgentProfileSchema.parse({ ...base, uncappedWorkers: true })).toEqual({
    ...base,
    uncappedWorkers: true,
  });
  expect(AgentProfileSchema.parse({ ...base, maxWorkers: 8, uncappedWorkers: false })).toEqual({
    ...base,
    maxWorkers: 8,
    uncappedWorkers: false,
  });
  expect(AgentProfileSchema.safeParse({ ...base, maxWorkers: null }).success).toBe(false);
  expect(AgentProfileSchema.safeParse({ ...base, maxWorkers: 0 }).success).toBe(false);
  expect(AgentProfileSchema.safeParse({ ...base, uncappedWorkers: "yes" }).success).toBe(false);
});

describe("profile nodeAccess schema & migration", () => {
  const base = { id: "chat-only", name: "Chat Only", provider: "claude" };

  it("accepts none (chat-only) and selected nodes configurations", () => {
    const chatOnly = { ...base, nodeAccess: { mode: "none" as const } };
    expect(AgentProfileSchema.parse(chatOnly)).toEqual(chatOnly);
    expect(WireProfileSchema.parse(chatOnly)).toEqual(chatOnly);

    const multiNode = {
      ...base,
      id: "multi",
      name: "Multi Node",
      nodeAccess: {
        mode: "selected" as const,
        includeMainHost: true,
        nodeIds: ["mac-studio", "build-box"],
        primaryNodeId: "mac-studio",
      },
    };
    expect(AgentProfileSchema.parse(multiNode)).toEqual(multiNode);
    expect(WireProfileSchema.parse(multiNode)).toEqual(multiNode);
    expect(AgentProfileLaunchSchema.parse({ profile: multiNode })).toEqual({ profile: multiNode });
  });

  it("rejects malformed nodeAccess modes and empty node IDs", () => {
    expect(ProfileNodeAccessSchema.safeParse({ mode: "all" }).success).toBe(false);
    expect(ProfileNodeAccessSchema.safeParse({ mode: "selected", nodeIds: [""] }).success).toBe(
      false,
    );
    expect(ProfileNodeAccessSchema.safeParse({ mode: "selected", primaryNodeId: "" }).success).toBe(
      false,
    );
    expect(
      ProfileNodeAccessSchema.safeParse({ mode: "selected", includeMainHost: "yes" }).success,
    ).toBe(false);
  });

  it("defaults omitted nodeAccess to Main Host and preserves legacy excludedEnvironments", () => {
    const legacy = {
      ...base,
      id: "legacy",
      name: "Legacy",
      excludedEnvironments: ["container" as const],
    };
    const parsed = AgentProfileSchema.parse(legacy);
    expect(parsed.excludedEnvironments).toEqual(["container"]);
    expect(parsed.nodeAccess).toBeUndefined();
    expect(resolveProfileNodeAccess(parsed.nodeAccess)).toEqual({
      mode: "selected",
      includeMainHost: true,
      nodeIds: [],
    });
  });

  it("normalizes duplicates, dangling primaryNodeId, remote-only primary, and empty selection", () => {
    expect(
      resolveProfileNodeAccess({
        mode: "selected",
        includeMainHost: true,
        nodeIds: [" mac-studio ", "mac-studio", "gpu-box"],
        primaryNodeId: "missing-node",
      }),
    ).toEqual({
      mode: "selected",
      includeMainHost: true,
      nodeIds: ["mac-studio", "gpu-box"],
    });

    expect(
      resolveProfileNodeAccess({
        mode: "selected",
        includeMainHost: false,
        nodeIds: ["gpu-box", "build-box"],
      }),
    ).toEqual({
      mode: "selected",
      includeMainHost: false,
      nodeIds: ["gpu-box", "build-box"],
      primaryNodeId: "gpu-box",
    });

    // Fail closed to chat-only if neither Main Host nor any linked node is selected.
    expect(
      resolveProfileNodeAccess({
        mode: "selected",
        includeMainHost: false,
        nodeIds: [],
      }),
    ).toEqual({ mode: "none" });

    expect(normalizeProfileNodeAccess(undefined)).toBeUndefined();
    expect(normalizeProfileNodeAccess({ mode: "none" })).toEqual({ mode: "none" });
    expect(
      normalizeProfileNodeAccess({
        mode: "selected",
        includeMainHost: true,
        nodeIds: ["a", "a"],
        primaryNodeId: "a",
      }),
    ).toEqual({
      mode: "selected",
      includeMainHost: true,
      nodeIds: ["a"],
      primaryNodeId: "a",
    });
  });

  it("preserves nodeAccess and excludedEnvironments across v1->v2 profile library migration", () => {
    const { library } = migrateToProfileLibrary({
      agentProfiles: [
        {
          id: "chat",
          name: "Chat",
          provider: "claude",
          nodeAccess: { mode: "none" },
          excludedEnvironments: ["container"],
        },
        {
          id: "remote",
          name: "Remote",
          provider: "codex",
          nodeAccess: {
            mode: "selected",
            includeMainHost: false,
            nodeIds: ["build-box"],
            primaryNodeId: "build-box",
          },
        },
      ],
    });
    expect(library.profiles.find((p) => p.id === "chat")?.nodeAccess).toEqual({ mode: "none" });
    expect(library.profiles.find((p) => p.id === "chat")?.excludedEnvironments).toEqual([
      "container",
    ]);
    expect(library.profiles.find((p) => p.id === "remote")?.nodeAccess).toEqual({
      mode: "selected",
      includeMainHost: false,
      nodeIds: ["build-box"],
      primaryNodeId: "build-box",
    });
  });
});

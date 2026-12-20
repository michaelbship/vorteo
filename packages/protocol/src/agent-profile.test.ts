import { describe, expect, it } from "vitest";
import {
  AgentProfileSchema,
  ProfileNodeAccessSchema,
  normalizeProfileNodeAccess,
  profileModels,
  resolveProfileNodeAccess,
  withProfileModels,
} from "./agent-profile.js";
import {
  linesForPermissionLevel,
  linesThatCannotRun,
  resolveProfileLineMode,
  type ProfileLineMode,
} from "./profile-permission-level.js";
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

describe("one permission level for a profile: what each model line launches with", () => {
  const copilotAgent = "https://agentclientprotocol.com/protocol/session-modes#agent";
  const mode = (modeId: string, steppedDown = false): ProfileLineMode => ({
    kind: "mode",
    modeId,
    ...(steppedDown ? { steppedDown: true } : {}),
  });
  const tool = (modeId?: string, steppedDown = false): ProfileLineMode => ({
    kind: "provider-set",
    modeId,
    ...(steppedDown ? { steppedDown: true } : {}),
  });
  const cannotRun = { kind: "cannot-run" } as const;
  const thirdPartyModes = [{ id: "unrestricted", isUnattended: true }, { id: "ask" }];
  const rows: Array<{
    row: string;
    level?: string;
    provider: string;
    line?: string;
    offered?: Array<{ id: string; isUnattended?: boolean }>;
    defaultModeId?: string;
    expected: ProfileLineMode;
  }> = [
    {
      row: "R1",
      provider: "claude",
      line: "bypassPermissions",
      expected: mode("bypassPermissions"),
    },
    {
      row: "R2",
      level: "future",
      provider: "claude",
      expected: { kind: "unknown-level", level: "future" },
    },
    {
      row: "R3",
      level: "auto",
      provider: "codex",
      line: "auto-review",
      expected: mode("auto-review"),
    },
    { row: "R4", level: "accept-edits", provider: "codex", expected: mode("auto") },
    {
      row: "R5 / E4",
      level: "ask-first",
      provider: "codex",
      offered: [{ id: "auto" }],
      expected: mode("read-only", true),
    },
    { row: "R6", level: "read-only", provider: "omp", line: "full", expected: cannotRun },
    {
      row: "R7",
      level: "ask-first",
      provider: "plugin-x",
      line: "custom",
      expected: tool("custom"),
    },
    {
      row: "R8",
      level: "full-access",
      provider: "plugin-x",
      offered: thirdPartyModes,
      expected: mode("unrestricted"),
    },
    {
      row: "R9 explicit",
      level: "auto",
      provider: "plugin-x",
      line: "unrestricted",
      offered: thirdPartyModes,
      expected: tool("ask"),
    },
    {
      row: "R9 default",
      level: "auto",
      provider: "plugin-x",
      defaultModeId: "unrestricted",
      offered: thirdPartyModes,
      expected: tool("ask"),
    },
    {
      row: "R9 no alternative",
      level: "auto",
      provider: "plugin-x",
      defaultModeId: "unrestricted",
      offered: [{ id: "unrestricted", isUnattended: true }],
      expected: cannotRun,
    },
    { row: "E1", level: "auto", provider: "grok", expected: cannotRun },
    { row: "E2", level: "full-access", provider: "pi", line: "custom", expected: tool("custom") },
    { row: "E3", level: "auto", provider: "copilot", expected: tool(copilotAgent, true) },
    {
      row: "E5",
      level: "auto",
      provider: "claude",
      offered: [{ id: "acceptEdits" }, { id: "default" }],
      expected: mode("acceptEdits", true),
    },
    { row: "E6", level: "auto", provider: "antigravity", expected: tool("auto") },
    {
      row: "Antigravity Accept edits",
      level: "accept-edits",
      provider: "antigravity",
      expected: tool("accept-edits"),
    },
    { row: "E7", level: "full-access", provider: "antigravity", expected: mode("full-access") },
    {
      row: "E8",
      level: "auto",
      provider: "claude",
      line: "bypassPermissions",
      expected: mode("auto"),
    },
    {
      row: "E9",
      level: "auto",
      provider: "claude",
      line: "default",
      expected: mode("default", true),
    },
    { row: "E10", level: "ask-first", provider: "omp", line: "write", expected: mode("ask") },
    {
      row: "E11",
      level: "attended",
      provider: "claude",
      line: "plan",
      expected: { kind: "unknown-level", level: "attended" },
    },
  ];
  it.each(rows)(
    "$row: $level on $provider line $line",
    ({ level, provider, line, offered, defaultModeId, expected }) => {
      expect(
        resolveProfileLineMode(
          level === undefined ? {} : { permissionLevel: level },
          line === undefined ? {} : { modeId: line },
          provider,
          offered,
          defaultModeId,
        ),
      ).toEqual(expected);
    },
  );

  it("a line no mode fits at the level is found, so the save is refused (R6)", () => {
    const lines = [
      { provider: "claude", model: "opus", modeId: "bypassPermissions" },
      { provider: "grok", model: "grok", modeId: "full-access" },
      { provider: "omp", model: "local", modeId: "full" },
    ];
    expect(
      linesThatCannotRun({ permissionLevel: "read-only" }, lines, (provider) => provider),
    ).toEqual([lines[1], lines[2]]);
    expect(linesThatCannotRun({}, lines, (provider) => provider)).toEqual([]);
  });

  it("a profile whose lines differ is saved with each line's mode, so a reader that ignores the level launches the same", () => {
    const saved = AgentProfileSchema.parse(
      withProfileModels({ id: "p", name: "Review", provider: "claude" }, [
        {
          provider: "claude",
          model: "opus",
          modeId: "bypassPermissions",
          thinkingOptionId: "high",
        },
        { provider: "codex", model: "gpt", modeId: "auto" },
        { provider: "opencode", model: "local", modeId: "build" },
      ]),
    );
    const leveled = { ...saved, permissionLevel: "read-only" };
    const written = withProfileModels(
      leveled,
      linesForPermissionLevel(leveled, profileModels(leveled), (provider) => provider),
    );
    const { permissionLevel: _ignored, ...olderReader } = AgentProfileSchema.parse(written);
    expect(profileModels(olderReader).map((line) => line.modeId)).toEqual([
      "plan",
      "read-only",
      "plan",
    ]);
    expect(olderReader.modeId).toBe("plan");
    expect(profileModels(olderReader)[0]?.thinkingOptionId).toBe("high");
  });
});

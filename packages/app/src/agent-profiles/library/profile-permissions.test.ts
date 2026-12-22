import { describe, expect, it } from "vitest";
import type { ProfileModelEntry } from "@getpaseo/protocol/agent-profile";
import { linesForSave, permissionRowState } from "./profile-permissions";

const TYPES: Record<string, string> = {
  "claude-account-work": "claude",
  "gateway-account-1": "claude",
};
const typeOf = (provider: string) => TYPES[provider] ?? provider;
const copilotAgent = "https://agentclientprotocol.com/protocol/session-modes#agent";
const profile = { permissionLevel: "auto" };
const claudeWithoutAuto = () => ({
  modes: [
    { id: "default", label: "Always Ask" },
    { id: "acceptEdits", label: "Accept File Edits" },
  ],
});

describe("profile permission level: what a save writes", () => {
  it.each([
    {
      name: "choosing Auto rewrites Claude and Codex and steps down for Copilot",
      lines: [
        { provider: "claude", modeId: "plan" },
        { provider: "codex", modeId: "read-only" },
        { provider: "copilot", modeId: "allow-all" },
      ],
      modes: ["auto", "auto-review", copilotAgent],
    },
    {
      name: "an account without Claude Auto writes Accept File Edits",
      lines: [{ provider: "claude-account-work", modeId: "bypassPermissions" }],
      catalogs: claudeWithoutAuto,
      modes: ["acceptEdits"],
    },
    {
      name: "a pay-per-use account keeps its reference while its mode changes",
      lines: [{ provider: "gateway-account-1", modeId: "bypassPermissions" }],
      modes: ["auto"],
    },
  ])("$name", ({ lines, catalogs, modes }) => {
    const written = linesForSave(profile, lines, typeOf, catalogs, true);
    expect(written.map((line) => line.modeId)).toEqual(modes);
    expect(written.map((line) => line.provider)).toEqual(lines.map((line) => line.provider));
  });

  it("flags a Grok line that cannot run at Auto", () => {
    expect(permissionRowState(profile, [{ provider: "grok" }], typeOf).lines).toEqual([
      { kind: "cannot-run" },
    ]);
  });

  it("does not mutate the saved line when resolving a new mode", () => {
    const line: ProfileModelEntry = {
      provider: "claude-account-work",
      modeId: "bypassPermissions",
    };
    linesForSave({ permissionLevel: "read-only" }, [line], typeOf);
    expect(line).toEqual({ provider: "claude-account-work", modeId: "bypassPermissions" });
  });
});

describe("profile permission level: the row before a save", () => {
  it("proposes Accept edits from Planner and marks OpenCode as set by the tool", () => {
    const state = permissionRowState(
      {},
      [
        { provider: "claude", modeId: "bypassPermissions" },
        { provider: "codex", modeId: "auto" },
        { provider: "opencode", modeId: "build" },
      ],
      typeOf,
    );
    expect(state).toMatchObject({
      level: "accept-edits",
      proposed: true,
      linesDiffer: true,
      lines: [
        { kind: "mode", modeId: "bypassPermissions" },
        { kind: "mode", modeId: "auto" },
        { kind: "provider-set", modeId: "build" },
      ],
    });
  });

  it("shows no level for a word this build does not know", () => {
    const state = permissionRowState(
      { permissionLevel: "supervised" },
      [{ provider: "claude", modeId: "default" }],
      typeOf,
    );
    expect(state).toMatchObject({ level: undefined, unknownLevel: true, proposed: false });
  });
});

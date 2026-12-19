import { describe, expect, it } from "vitest";
import type { ProfileModelEntry } from "@getpaseo/protocol/agent-profile";
import { linesForSave, permissionRowState } from "./profile-permissions";

const TYPES: Record<string, string> = {
  "claude-account-work": "claude",
  "gateway-account-1": "claude",
};
const typeOf = (provider: string) => TYPES[provider] ?? provider;

describe("profile permission level: what a save writes", () => {
  const cases: Array<{
    name: string;
    level: string;
    line: ProfileModelEntry;
    writes: ProfileModelEntry;
    shows: string;
  }> = [
    {
      name: "a line already within the level keeps its mode",
      level: "unattended",
      line: { provider: "codex", modeId: "auto" },
      writes: { provider: "codex", modeId: "auto" },
      shows: "level",
    },
    {
      name: "a wider line is lowered to the mode vouched for at the level",
      level: "read-only",
      line: { provider: "claude", modeId: "bypassPermissions" },
      writes: { provider: "claude", modeId: "plan" },
      shows: "level",
    },
    {
      name: "a provider with no mode at the level cannot run and keeps its saved mode",
      level: "read-only",
      line: { provider: "copilot", modeId: "allow-all" },
      writes: { provider: "copilot", modeId: "allow-all" },
      shows: "cannot-run",
    },
    {
      name: "a mode Vorteo cannot check is kept and marked as set by the provider",
      level: "attended",
      line: { provider: "claude", modeId: "someFutureMode" },
      writes: { provider: "claude", modeId: "someFutureMode" },
      shows: "provider-set",
    },
    {
      name: "a line naming one account keeps it; the daemon decides which account serves it",
      level: "attended",
      line: { provider: "claude-account-work", modeId: "default" },
      writes: { provider: "claude-account-work", modeId: "default" },
      shows: "level",
    },
    {
      name: "a line naming a pay-per-use gateway keeps its account",
      level: "attended",
      line: { provider: "gateway-account-1", modeId: "bypassPermissions" },
      writes: { provider: "gateway-account-1", modeId: "default" },
      shows: "level",
    },
  ];

  it.each(cases)("$name", ({ level, line, writes, shows }) => {
    const profile = { permissionLevel: level };
    expect(linesForSave(profile, [line], typeOf)).toEqual([writes]);
    expect(permissionRowState(profile, [line], typeOf).lines).toEqual([shows]);
  });

  it("never changes the lines passed in", () => {
    const line: ProfileModelEntry = {
      provider: "claude-account-work",
      modeId: "bypassPermissions",
    };
    linesForSave({ permissionLevel: "read-only" }, [line], typeOf);
    expect(line).toEqual({ provider: "claude-account-work", modeId: "bypassPermissions" });
  });
});

describe("profile permission level: the row before a save", () => {
  it("proposes the tightest level the lines use when none is saved", () => {
    const state = permissionRowState(
      {},
      [
        { provider: "claude", modeId: "bypassPermissions" },
        { provider: "codex", modeId: "auto" },
      ],
      typeOf,
    );
    expect(state).toMatchObject({ level: "attended", proposed: true, linesDiffer: true });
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

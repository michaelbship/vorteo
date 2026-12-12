import { describe, expect, it } from "vitest";
import type { AgentProfile } from "@getpaseo/protocol/messages";
import { defaultProfile, ensureDefaultProfile, libraryStartProfile } from "./default-profile";

const first: AgentProfile = { id: "first", name: "First", provider: "codex" };
const second: AgentProfile = { id: "second", name: "Second", provider: "claude" };

describe("default configuration", () => {
  it("waits for configurations, then selects the first available", () => {
    expect(defaultProfile(null)).toBeUndefined();
    expect(defaultProfile([])).toBeUndefined();
    expect(defaultProfile([first, second])).toBe(first);
  });
  it("preserves an explicit default regardless of list order", () => {
    const selected = { ...second, isDefault: true };
    const profiles = [first, selected];
    expect(defaultProfile(profiles)).toBe(selected);
    expect(ensureDefaultProfile(profiles)).toBe(profiles);
  });
  it("replaces a removed default and persists the replacement on save", () => {
    expect(defaultProfile([second])).toBe(second);
    expect(ensureDefaultProfile([second])).toEqual([{ ...second, isDefault: true }]);
    expect(second.isDefault).toBeUndefined();
  });
  it("handles first creation and removal of the last configuration", () => {
    expect(ensureDefaultProfile([first])).toEqual([{ ...first, isDefault: true }]);
    expect(ensureDefaultProfile([])).toEqual([]);
  });
});

it("prefers the account default and falls back when it was removed or excluded", () => {
  const profiles = [
    { id: "one", name: "One", provider: "codex", isDefault: true },
    { id: "two", name: "Two", provider: "codex" },
  ];
  expect(defaultProfile(profiles, "two")?.id).toBe("two");
  expect(defaultProfile(profiles, "deleted")?.id).toBe("one");
  expect(defaultProfile([], "two")).toBeUndefined();
});

// Review S1, 11 December: an account starts on the shared list's one default when it fits, else
// the first that fits in the list's order; a per-provider group default never decides.
const row = (id: string, isDefault = false) => ({ id, isDefault });
const CODEX = [row("shared-profile/codex/reviewer"), row("shared-profile/codex/builder", true)];

describe("the profile an account starts on", () => {
  it("is the list's default when it fits", () => {
    const claude = [
      row("shared-profile/claude/fable-h"),
      row("shared-profile/claude/planner", true),
    ];
    const library = {
      defaultProfileId: "shared-profile/claude/planner",
      order: ["shared-profile/claude/fable-h", "shared-profile/claude/planner"],
    };
    expect(libraryStartProfile(claude, library)?.id).toBe("shared-profile/claude/planner");
  });

  it("is the first that fits in the list's order otherwise, not the group default", () => {
    const library = {
      defaultProfileId: "shared-profile/claude/planner",
      order: [
        "shared-profile/claude/planner",
        "shared-profile/codex/reviewer",
        "shared-profile/codex/builder",
      ],
    };
    expect(libraryStartProfile(CODEX, library)?.id).toBe("shared-profile/codex/reviewer");
    // The list's order decides, not the order the rows came in.
    const reordered = { ...library, order: library.order.toReversed() };
    expect(libraryStartProfile(CODEX, reordered)?.id).toBe("shared-profile/codex/builder");
  });

  it("is the first that fits without the list, still not the group default", () => {
    expect(libraryStartProfile(CODEX, undefined)?.id).toBe("shared-profile/codex/reviewer");
  });

  it("is nothing when no profile fits", () => {
    expect(libraryStartProfile([], undefined)).toBeUndefined();
    expect(libraryStartProfile(undefined, undefined)).toBeUndefined();
  });
});

import { describe, expect, it } from "vitest";
import type { ProfileLibrary } from "@getpaseo/protocol/agent-profile";
import type { SkillInstallation } from "@getpaseo/protocol/skill-library";
import { classifyThreadSkills, findThreadProfile } from "./setup-card-model";

function skill(
  overrides: Partial<SkillInstallation> & Pick<SkillInstallation, "identity" | "name">,
): SkillInstallation {
  return {
    id: `skill:${overrides.identity}`,
    description: "",
    path: `/skills/${overrides.identity}`,
    resolvedPath: null,
    owner: "personal",
    providers: ["claude", "codex"],
    sha256: null,
    files: [],
    issues: [],
    source: null,
    managed: false,
    discovery: "filesystem",
    ...overrides,
  };
}

describe("setup-card-model", () => {
  it("resolves saved profiles from a running thread's legacy profile ID", () => {
    const profile = {
      id: "shared-profile/claude/site-lead",
      name: "Site Lead",
      provider: "claude",
    };
    const library: ProfileLibrary = {
      version: 2,
      revision: 1,
      defaultProfileId: profile.id,
      aliases: { "legacy-lead": profile.id },
      profiles: [profile],
    };
    expect(findThreadProfile(library, { id: "legacy-lead" })).toBe(profile);
    expect(findThreadProfile(library, { id: "removed" })).toBeUndefined();
  });

  it("classifies active, policy-skipped, wrong-provider, and errored skills honestly", () => {
    const result = classifyThreadSkills({
      providerType: "claude",
      policy: { mode: "inherit", include: [], exclude: ["framing-calc"] },
      skills: [
        skill({
          identity: "cabinet-specs",
          name: "cabinet-specs",
          owner: "project",
          description: "Kitchen cabinet clearances.",
        }),
        skill({
          identity: "paseo",
          name: "paseo",
          owner: "vorteo",
          description: "Work with threads and workspaces.",
        }),
        skill({
          identity: "framing-calc",
          name: "framing-calc",
          owner: "personal",
        }),
        skill({
          identity: "codex-only",
          name: "codex-only",
          owner: "personal",
          providers: ["codex"],
        }),
        skill({
          identity: "broken-tile",
          name: "broken-tile",
          owner: "project",
          issues: ["SKILL.md is missing frontmatter"],
        }),
      ],
    });

    expect(result.active.map((item) => item.identity)).toEqual(["cabinet-specs", "paseo"]);
    expect(result.groupedActive.map((group) => `${group.owner}:${group.skills.length}`)).toEqual([
      "project:1",
      "vorteo:1",
    ]);
    expect(result.skipped.map(({ identity, isIssue }) => ({ identity, isIssue }))).toEqual([
      { identity: "broken-tile", isIssue: true },
      { identity: "codex-only", isIssue: false },
      { identity: "framing-calc", isIssue: false },
    ]);
  });
});

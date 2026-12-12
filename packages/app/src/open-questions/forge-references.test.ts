import type { AgentQuestion } from "@getpaseo/protocol/agent-questions";
import { describe, expect, it } from "vitest";
import {
  createQuestionForgeShorthand,
  extractQuestionForgeLinks,
  formatQuestionDescriptionBlocks,
  resolveQuestionForgeContext,
} from "./forge-references";

function makeQuestion(overrides: Partial<AgentQuestion> = {}): AgentQuestion {
  return {
    id: "q-1",
    question: "Approve factory:ready for #840 or #820?",
    why: "Needs review.",
    recommendedDefault: "Label none yet",
    askedAt: "2026-12-07T12:00:00Z",
    askedBy: "agent-triage",
    status: "open",
    ...overrides,
  };
}

describe("resolveQuestionForgeContext", () => {
  it("resolves remoteUrl and pullRequest directly from the agent workspace", () => {
    const workspaces = new Map([
      [
        "ws-1",
        {
          projectId: "proj-1",
          forge: "github",
          gitRuntime: { remoteUrl: "git@github.com:example-org/vorteo.git" },
          githubRuntime: {
            pullRequest: {
              number: 856,
              url: "https://github.com/example-org/vorteo/pull/856",
              title: "Tidy mobile composer row",
              state: "OPEN",
              baseRefName: "main",
              headRefName: "feat/mobile",
              isMerged: false,
              isDraft: false,
            },
          },
          project: undefined,
        },
      ],
    ]);

    const context = resolveQuestionForgeContext({ workspaceId: "ws-1" }, workspaces);
    expect(context).toEqual({
      forge: "github",
      remoteUrl: "git@github.com:example-org/vorteo.git",
      pullRequest: {
        number: 856,
        url: "https://github.com/example-org/vorteo/pull/856",
        title: "Tidy mobile composer row",
        state: "OPEN",
        isMerged: false,
        isDraft: false,
      },
    });
  });

  it("falls back to sibling workspaces in the same project when a system workspace lacks a checkout remote", () => {
    const workspaces = new Map([
      [
        "ws-triage",
        {
          projectId: "proj-1",
          forge: undefined,
          gitRuntime: null,
          githubRuntime: null,
          project: undefined,
        },
      ],
      [
        "ws-main",
        {
          projectId: "proj-1",
          forge: "github",
          gitRuntime: null,
          githubRuntime: null,
          project: {
            projectKey: "/repo",
            projectName: "vorteo",
            checkout: {
              cwd: "/repo",
              isGit: true as const,
              currentBranch: "main",
              remoteUrl: "https://github.com/example-org/vorteo.git",
              worktreeRoot: "/repo",
              isPaseoOwnedWorktree: false as const,
              mainRepoRoot: "/repo",
            },
          },
        },
      ],
    ]);

    const context = resolveQuestionForgeContext({ workspaceId: "ws-triage" }, workspaces);
    expect(context).toEqual({
      forge: "github",
      remoteUrl: "https://github.com/example-org/vorteo.git",
      pullRequest: null,
    });
  });
});

describe("extractQuestionForgeLinks", () => {
  it("extracts workspace PR first, upgrades PR mentions, handles PR continuations, and deduplicates", () => {
    const question = makeQuestion({
      question: "Approve factory:ready for #840 or untrusted #820?",
      why:
        "Autonomous intake is paused. #840 fixes preview wrapping. #820 adds keyboard controls. " +
        "Still excluded: #819, #816 (tied to fork PR #815), and #817 (tied to fork PR #815 and #816).",
      input: {
        kind: "multi",
        options: [
          { id: "a", label: "Label #840 ready", description: "Keep #820 deferred." },
          {
            id: "b",
            label: "Review upstream PR",
            description: "Compare against https://github.com/other-org/tool/pull/42.",
          },
        ],
      },
    });

    const links = extractQuestionForgeLinks(question, {
      forge: "github",
      remoteUrl: "git@github.com:example-org/vorteo.git",
      pullRequest: {
        number: 856,
        url: "https://github.com/example-org/vorteo/pull/856",
        title: "Link URLs in descriptions",
        state: "OPEN",
        isMerged: false,
        isDraft: true,
      },
    });

    expect(links.map((l) => ({ label: l.label, kind: l.kind, href: l.href }))).toEqual([
      {
        label: "PR #856",
        kind: "pr",
        href: "https://github.com/example-org/vorteo/pull/856",
      },
      {
        label: "other-org/tool#42",
        kind: "pr",
        href: "https://github.com/other-org/tool/pull/42",
      },
      {
        label: "#840",
        kind: "issue",
        href: "https://github.com/example-org/vorteo/issues/840",
      },
      {
        label: "#820",
        kind: "issue",
        href: "https://github.com/example-org/vorteo/issues/820",
      },
      {
        label: "#819",
        kind: "issue",
        href: "https://github.com/example-org/vorteo/issues/819",
      },
      {
        label: "PR #816",
        kind: "pr",
        href: "https://github.com/example-org/vorteo/pull/816",
      },
      {
        label: "PR #815",
        kind: "pr",
        href: "https://github.com/example-org/vorteo/pull/815",
      },
      {
        label: "#817",
        kind: "issue",
        href: "https://github.com/example-org/vorteo/issues/817",
      },
    ]);
    expect(links[0]).toMatchObject({
      isPrimaryPullRequest: true,
      title: "Link URLs in descriptions",
      stateLabel: "Draft",
    });
  });

  it("still extracts explicit GitHub PR URLs when workspace remote context is absent", () => {
    const question = makeQuestion({
      question: "Ship PR?",
      why: "Ready to merge https://github.com/example-org/vorteo/pull/901 after review.",
    });

    const links = extractQuestionForgeLinks(question, null);
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({
      kind: "pr",
      forge: "github",
      number: 901,
      label: "example-org/vorteo#901",
      href: "https://github.com/example-org/vorteo/pull/901",
    });
  });
});

describe("createQuestionForgeShorthand", () => {
  it("resolves PR #N to /pull/N and #N to /issues/N on GitHub", () => {
    const shorthand = createQuestionForgeShorthand({
      forge: "github",
      remoteUrl: "git@github.com:example-org/vorteo.git",
    });
    expect(shorthand).not.toBeNull();
    expect(shorthand?.resolve("PR #815")).toBe("https://github.com/example-org/vorteo/pull/815");
    expect(shorthand?.resolve("#840")).toBe("https://github.com/example-org/vorteo/issues/840");
    expect(shorthand?.resolve("other-org/repo#12")).toBe(
      "https://github.com/other-org/repo/issues/12",
    );
  });
});

describe("formatQuestionDescriptionBlocks", () => {
  it("splits a dense monolithic triage paragraph into scannable blocks at issue and summary boundaries", () => {
    const dense =
      "Autonomous intake is paused (25 unstarted ready issues, cap 4). " +
      "#840 (by AubreyF, 0 edits) is a bounded regression fix in preview-broker-client.mjs with unit tests and zero overlaps. " +
      "#820 was written by untrusted external account @contributor (0 edits), so Triage cannot auto-label it. " +
      "Still excluded (by untrusted @contributor): #819, #816 (tied to fork PR #815), and #817.";

    const blocks = formatQuestionDescriptionBlocks(dense);
    expect(blocks).toEqual([
      {
        kind: "paragraph",
        text: "Autonomous intake is paused (25 unstarted ready issues, cap 4).",
      },
      {
        kind: "paragraph",
        text: "#840 (by AubreyF, 0 edits) is a bounded regression fix in preview-broker-client.mjs with unit tests and zero overlaps.",
      },
      {
        kind: "paragraph",
        text: "#820 was written by untrusted external account @contributor (0 edits), so Triage cannot auto-label it.",
      },
      {
        kind: "paragraph",
        text: "Still excluded (by untrusted @contributor): #819, #816 (tied to fork PR #815), and #817.",
      },
    ]);
  });

  it("preserves explicit paragraphs and bullet lists", () => {
    const structured =
      "Changes in PR #900:\n\n- Fixes modal spacing\n- Adds GitHub links\n\nReady to ship.";
    expect(formatQuestionDescriptionBlocks(structured)).toEqual([
      { kind: "paragraph", text: "Changes in PR #900:" },
      { kind: "bullet", marker: "-", text: "Fixes modal spacing" },
      { kind: "bullet", marker: "-", text: "Adds GitHub links" },
      { kind: "paragraph", text: "Ready to ship." },
    ]);
  });
});

import { describe, expect, it } from "vitest";
import { resolveCloseAgentTabPolicy } from "./close-tab-policy";

describe("resolveCloseAgentTabPolicy", () => {
  // Closing a tab once archived the thread; archiving now lives in the sidebar with Undo.
  it.each([
    { scenario: "root thread", agent: { parentAgentId: null } },
    { scenario: "subagent", agent: { parentAgentId: "parent-agent" } },
    { scenario: "missing agent (null)", agent: null },
    { scenario: "missing agent (undefined)", agent: undefined },
  ])("only closes the tab for a $scenario", ({ agent }) => {
    expect(resolveCloseAgentTabPolicy(agent)).toEqual({ kind: "layout-only" });
  });
});

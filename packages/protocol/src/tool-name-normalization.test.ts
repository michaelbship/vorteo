import { describe, expect, it } from "vitest";
import { getPaseoToolLeafName, isPaseoToolName } from "./tool-name-normalization.js";

describe("tool-name-normalization", () => {
  it.each([
    ["mcp__paseo__publish_artifact", "publish_artifact", true],
    ["mcp__paseo_voice__create_agent", "create_agent", true],
    ["paseo.publish_artifact", "publish_artifact", true],
    ["paseo_voice.create_agent", "create_agent", true],
    ["mcp_paseo_publish_artifact", "publish_artifact", true],
    ["mcp_paseo_update_checklist", "update_checklist", true],
    ["mcp_paseo_update_questions", "update_questions", true],
    ["mcp_paseo_append_journal", "append_journal", true],
    ["  MCP_PASEO_Publish_Artifact  ", "publish_artifact", true],
    ["mcp_paseo_tool2_v1", "tool2_v1", true],
    ["mcp_paseo_speak", "speak", false],
    ["mcp__paseo__speak", "speak", false],
    ["paseo.speak", "speak", false],
  ])("normalizes %s to leaf %s (isPaseo=%s)", (toolName, expectedLeaf, expectedPaseo) => {
    expect(getPaseoToolLeafName(toolName)).toBe(expectedLeaf);
    expect(isPaseoToolName(toolName)).toBe(expectedPaseo);
  });

  it.each([
    "Bash",
    "Read",
    "mcp__other_server__publish_artifact",
    "mcp_other_publish_artifact",
    "not_mcp_paseo_publish_artifact",
    "mcp_paseo_",
    "mcp_paseo__publish_artifact",
    "mcp_paseo_foo__bar",
    "mcp_paseo_123",
    "mcp_paseo_publish-artifact",
    "mcp_paseo_foo.bar",
    "paseo_publish_artifact",
  ])("rejects non-matching or malformed tool name %s", (toolName) => {
    expect(getPaseoToolLeafName(toolName)).toBeNull();
    expect(isPaseoToolName(toolName)).toBe(false);
  });
});

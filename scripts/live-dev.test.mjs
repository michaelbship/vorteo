import assert from "node:assert/strict";
import { test } from "node:test";
import { mergeNeedsDeclarations } from "./live-dev.mjs";

// A promote whose merge changed only the plugin SDK and a built-in plugin was refused: the commit
// hook typechecked the plugins against the plugin SDK's stale built declarations.
test("a merge that changes a built package rebuilds declarations before the commit hook", () => {
  const cases = [
    [["packages/server/src/server/index.ts"], true],
    [
      ["packages/plugin/src/server/acp.ts", "plugins/antigravity-provider/server/provider.ts"],
      true,
    ],
    [["packages/app/src/components/message.tsx", "docs/live-dev-mode.md"], false],
  ];
  for (const [files, expected] of cases) assert.equal(mergeNeedsDeclarations(files), expected);
});

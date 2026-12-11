import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { afterEach, expect, test, vi } from "vitest";

import { readVersionOutput } from "../../../../executable-resolution/executable-resolution.js";
import { claudeExecutableVersion } from "./agent.js";

const tempDirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

// A version-manager shim (volta, mise, asdf) keeps its file while the installation it selects
// changes. The catalog's version output rechecks within a minute for exactly this; agent start's
// model gate (assertClaudeModelRunsOn) reads claudeExecutableVersion.
test.skipIf(process.platform === "win32")(
  "agent start sees a version a shim selects no later than the catalog does",
  async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "paseo-claude-shim-"));
    tempDirs.push(dir);
    const selected = path.join(dir, "selected-version");
    const shim = path.join(dir, "claude");
    writeFileSync(selected, "2.1.0 (Claude Code)\n");
    writeFileSync(shim, `#!/bin/sh\ncat "${selected}"\n`, { mode: 0o755 });

    await expect(claudeExecutableVersion(shim)).resolves.toBe("2.1.0");
    await expect(readVersionOutput(shim, ["--version"], {})).resolves.toMatchObject({
      stdout: "2.1.0 (Claude Code)\n",
    });

    writeFileSync(selected, "2.2.0 (Claude Code)\n"); // the shim now selects an upgrade
    const tenMinutesLater = Date.now() + 10 * 60_000;
    const tenMonotonicMinutesLater = performance.now() + 10 * 60_000;
    vi.spyOn(Date, "now").mockReturnValue(tenMinutesLater);
    vi.spyOn(performance, "now").mockReturnValue(tenMonotonicMinutesLater);

    await expect(readVersionOutput(shim, ["--version"], {})).resolves.toMatchObject({
      stdout: "2.2.0 (Claude Code)\n",
    });
    await expect(claudeExecutableVersion(shim)).resolves.toBe("2.2.0");
  },
);

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  checkProviderHarnessUpdate,
  compareSemver,
  parseSemver,
  resetHarnessUpdateCache,
} from "./harness-update-checker.js";

afterEach(() => {
  resetHarnessUpdateCache();
});

describe("parseSemver and compareSemver", () => {
  it("parses standard and Claude-formatted CLI version strings", () => {
    expect(parseSemver("2.1.316 (Claude Code)")).toEqual([2, 1, 316]);
    expect(parseSemver("codex-cli 0.179.0")).toEqual([0, 179, 0]);
    expect(parseSemver("v1.11.0")).toEqual([1, 11, 0]);
    expect(parseSemver("not-a-version")).toBeNull();
  });

  it("compares major, minor, and patch versions accurately", () => {
    expect(compareSemver("2.1.356", "2.1.316")).toBeGreaterThan(0);
    expect(compareSemver("1.11.0", "0.84.4")).toBeGreaterThan(0);
    expect(compareSemver("0.179.0", "0.179.0")).toBe(0);
    expect(compareSemver("2.1.316", "2.1.356")).toBeLessThan(0);
  });
});

describe("checkProviderHarnessUpdate", () => {
  it("detects an outdated native Claude Code installation with native update instructions", async () => {
    const update = await checkProviderHarnessUpdate({
      providerType: "claude",
      resolveBinary: async () => "/Users/test/.local/bin/claude",
      resolveRealPath: async () => "/Users/test/.local/share/claude/versions/2.1.316",
      readInstalledVersion: async () => "2.1.316",
      readNpmPackageName: async () => null,
      fetchLatestNpmVersion: async (pkg) => {
        expect(pkg).toBe("@anthropic-ai/claude-code");
        return "2.1.356";
      },
      now: () => Date.parse("2026-12-22T20:00:00.000Z"),
    });

    expect(update).toEqual({
      cli: "Claude Code",
      installedVersion: "2.1.316",
      latestVersion: "2.1.356",
      checkedAt: "2026-12-22T20:00:00.000Z",
      affectedModels: [],
      instructions: "Run claude update in this environment, then select Refresh.",
    });
  });

  it("returns undefined when the installed harness matches or exceeds upstream", async () => {
    const update = await checkProviderHarnessUpdate({
      providerType: "codex",
      resolveBinary: async () => "/Users/test/.local/bin/codex",
      resolveRealPath: async () => "/Users/test/.codex/packages/standalone/current/bin/codex",
      readInstalledVersion: async () => "0.179.0",
      readNpmPackageName: async () => null,
      fetchLatestNpmVersion: async () => "0.179.0",
    });

    expect(update).toBeUndefined();
  });

  it("uses the resolved npm package name and gives npm upgrade instructions for npm-installed CLIs", async () => {
    const update = await checkProviderHarnessUpdate({
      providerType: "pi",
      resolveBinary: async () => "/Users/test/.nvm/bin/pi",
      resolveRealPath: async () =>
        "/Users/test/.nvm/lib/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js",
      readInstalledVersion: async () => "0.84.4",
      readNpmPackageName: async () => "@earendil-works/pi-coding-agent",
      fetchLatestNpmVersion: async (pkg) => {
        expect(pkg).toBe("@earendil-works/pi-coding-agent");
        return "1.11.0";
      },
      now: () => Date.parse("2026-12-22T20:00:00.000Z"),
    });

    expect(update).toMatchObject({
      cli: "Pi",
      installedVersion: "0.84.4",
      latestVersion: "1.11.0",
      instructions:
        "Run npm install -g @earendil-works/pi-coding-agent@latest in this environment, then select Refresh.",
    });
  });

  it("tailors instructions for Homebrew cask installations", async () => {
    const update = await checkProviderHarnessUpdate({
      providerType: "claude",
      resolveBinary: async () => "/opt/homebrew/bin/claude",
      resolveRealPath: async () => "/opt/homebrew/Caskroom/claude-code/2.1.316/claude",
      readInstalledVersion: async () => "2.1.316",
      readNpmPackageName: async () => null,
      fetchLatestNpmVersion: async () => "2.1.356",
    });

    expect(update?.instructions).toBe(
      "Run brew upgrade --cask claude-code in this environment, then select Refresh.",
    );
  });

  it("caches upstream checks across accounts and fails silently offline", async () => {
    const fetcher = vi.fn(async () => "2.1.356");
    let now = 1_000_000;
    const base = {
      providerType: "claude",
      resolveBinary: async () => "/usr/local/bin/claude",
      resolveRealPath: async () => "/Users/test/.local/share/claude/versions/2.1.316",
      readInstalledVersion: async () => "2.1.316",
      readNpmPackageName: async () => null,
      fetchLatestNpmVersion: fetcher,
      now: () => now,
    };

    await checkProviderHarnessUpdate(base);
    now += 30_000;
    await checkProviderHarnessUpdate({ ...base, force: true });
    expect(fetcher).toHaveBeenCalledTimes(1);

    // After the 60s force-refresh guard, an explicit refresh re-queries upstream.
    now += 61_000;
    await checkProviderHarnessUpdate({ ...base, force: true });
    expect(fetcher).toHaveBeenCalledTimes(2);

    // Offline failure returns undefined without throwing.
    resetHarnessUpdateCache();
    const offline = await checkProviderHarnessUpdate({
      ...base,
      fetchLatestNpmVersion: async () => null,
    });
    expect(offline).toBeUndefined();
  });
});

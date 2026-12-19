import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createGrokProvider, grokTransformer } from "./provider.js";

it("caches the version across inspection and status but reads sign-in on every check", async () => {
  const root = await mkdtemp(join(tmpdir(), "grok-cli-"));
  try {
    const script = join(root, "cli.cjs");
    await writeFile(
      script,
      `if(process.argv.slice(2).join()!=="--version") process.exit(1);
      require("node:fs").appendFileSync(process.env.GROK_HOME+"/calls","1");
      console.log("grok 1.0.112 (fixture)")`,
    );
    const provider = createGrokProvider();
    const launch = {
      command: process.execPath,
      args: [script, "agent", "stdio"],
      env: { GROK_HOME: root },
    };
    expect(provider.command).toEqual(["grok", "agent", "stdio"]);
    expect(await provider.status?.({})).toEqual({
      available: false,
      diagnostic: expect.stringContaining("Install"),
    });
    expect(await provider.status?.({ launch })).toMatchObject({
      available: false,
      reason: "sign_in_required",
      diagnostic: expect.stringContaining("device-auth"),
    });
    const failed = { ...launch, args: ["-e", "process.exit(1)", "--", "agent", "stdio"] };
    expect(await provider.status?.({ launch: failed })).toEqual({
      available: false,
      diagnostic: expect.any(String),
    });
    const inspect = provider.installation?.inspect;
    const signal = new AbortController().signal;
    expect(await inspect?.({ launch: { ...launch, resolved: true }, signal })).toEqual({
      status: "installed",
      version: "1.0.112",
    });
    await writeFile(
      join(root, "auth.json"),
      JSON.stringify({ "https://auth.x.ai::fixture": { key: "fixture" } }),
    );
    expect(await provider.status?.({ launch })).toEqual({
      available: true,
      diagnostic: "Grok CLI 1.0.112",
    });
    expect(await readFile(join(root, "calls"), "utf8")).toBe("1");
    await writeFile(script, 'console.log("grok 2.0.0")');
    expect(await provider.status?.({ launch })).toMatchObject({ diagnostic: "Grok CLI 2.0.0" });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
it("distinguishes Grok commands from installed skills", () => {
  for (const name of [
    "goal",
    "compact",
    "workflow",
    "context",
    "session-info",
    "deep-research",
    "always-approve",
    "custom",
  ]) {
    const command = grokTransformer.command?.({ name, description: "" }, { sessionId: "session" });
    expect(command?.kind).toBe(name === "custom" ? "skill" : "command");
  }
});

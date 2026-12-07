import { describe, expect, test } from "vitest";

import { findCodexThreadWriter, isCodexWriterConflict } from "./writer-lock.js";

const LOCK = "/home/owner/.codex/thread-writer-locks/thread-1.lock";

function fakeProcesses(table: Record<number, { ppid: number; args: string }>) {
  return async (command: string, args: string[]): Promise<string> => {
    if (command === "lsof") {
      expect(args).toEqual(["-t", "--", LOCK]);
      return Object.keys(table).join("\n");
    }
    const pid = Number(args.at(-1));
    const entry = table[pid];
    if (!entry) throw new Error("no such process");
    return `${entry.ppid} ${entry.args}\n`;
  };
}

describe("Codex thread writer", () => {
  test("recognises Codex's refusal for a thread another program writes", () => {
    expect(isCodexWriterConflict(new Error("thread t-1 already has an active writer"))).toBe(true);
    const wrapped = new Error("Failed to resume Codex thread t-1", {
      cause: new Error("thread t-1 already has an active writer"),
    });
    expect(isCodexWriterConflict(wrapped)).toBe(true);
    expect(isCodexWriterConflict(new Error("no rollout found for thread id t-1"))).toBe(false);
  });

  test.each([
    {
      args: "/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex -c features.code_mode_host=true app-server --analytics-default-enabled",
      kind: "chatgpt_desktop",
    },
    { args: "/Applications/Codex.app/Contents/Resources/codex app-server", kind: "codex_desktop" },
    {
      args: "/home/owner/.vscode/extensions/openai.chatgpt-26.1.0-darwin-arm64/bin/macos-aarch64/codex app-server",
      kind: "vscode_extension",
    },
    {
      args: "/home/owner/.codex/packages/app-server-daemon/releases/0.174.0/bin/codex app-server --listen unix:// --managed-daemon",
      kind: "codex_daemon",
    },
    { args: "/opt/homebrew/bin/codex resume", kind: "codex_cli" },
    { args: "/usr/local/bin/other-tool --flag", kind: "other", program: "other-tool" },
  ])("names $kind as the holder", async ({ args, kind, program }) => {
    const holder = await findCodexThreadWriter(
      { codexHome: "/home/owner/.codex", threadId: "thread-1" },
      { run: fakeProcesses({ 4242: { ppid: 1, args } }), daemonPid: 99 },
    );
    expect(holder).toEqual(program ? { kind, program } : { kind });
  });

  test("names another session of this daemon as Vorteo's own", async () => {
    const holder = await findCodexThreadWriter(
      { codexHome: "/home/owner/.codex", threadId: "thread-1" },
      {
        run: fakeProcesses({ 4242: { ppid: 99, args: "/opt/homebrew/bin/codex app-server" } }),
        daemonPid: 99,
      },
    );
    expect(holder).toEqual({ kind: "vorteo" });
  });

  test("returns nothing when no process can be named", async () => {
    const run = async () => {
      throw Object.assign(new Error("lsof exited 1"), { code: 1 });
    };
    expect(
      await findCodexThreadWriter(
        { codexHome: "/home/owner/.codex", threadId: "thread-1" },
        { run },
      ),
    ).toBeNull();
  });
});

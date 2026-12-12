import { describe, expect, test } from "vitest";

import { findCodexThreadWriter } from "./writer-lock.js";

const LOCK = "/home/owner/.codex/thread-writer-locks/thread-1.lock";
const HOME = { codexHome: "/home/owner/.codex", threadId: "thread-1" };

type Processes = Record<number, { ppid: number; executable: string; args: string }>;

function fakeProcesses(table: Processes) {
  return async (command: string, args: string[]): Promise<string> => {
    if (command === "lsof") {
      expect(args).toEqual(["-t", "--", LOCK]);
      return "4242\n";
    }
    const entry = table[Number(args.at(-1))];
    if (!entry) throw new Error("no such process");
    return args[1] === "args=" ? `${entry.args}\n` : `${entry.ppid} ${entry.executable}\n`;
  };
}

describe("Codex thread writer", () => {
  test("names the holder from its whole executable path, spaces included", async () => {
    const app =
      "/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex";
    const desktop = fakeProcesses({
      4242: { ppid: 1, executable: app, args: `${app} -c features.x=true app-server` },
    });
    expect(await findCodexThreadWriter(HOME, { run: desktop, daemonPid: 99 })).toEqual({
      kind: "chatgpt_desktop",
    });
    const helper = "/Users/owner/Library/Application Support/Tool/bin/helper";
    const other = fakeProcesses({
      4242: { ppid: 1, executable: helper, args: `${helper} --serve` },
    });
    expect(await findCodexThreadWriter(HOME, { run: other, daemonPid: 99 })).toEqual({
      kind: "other",
      program: "helper",
    });
  });

  test("names this daemon's app server under its durable session host as Vorteo", async () => {
    const run = fakeProcesses({
      4242: { ppid: 500, executable: "/opt/homebrew/bin/codex", args: "codex app-server" },
      500: {
        ppid: 1,
        executable: "/opt/homebrew/bin/node",
        args: "node /opt/vorteo/app/packages/server/dist/scripts/session-host-entrypoint.js",
      },
    });
    expect(await findCodexThreadWriter(HOME, { run, daemonPid: 99 })).toEqual({ kind: "vorteo" });
    // Without codex on its PATH, Vorteo runs the copy bundled in ChatGPT.app: still Vorteo's.
    const bundled =
      "/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex";
    const own = fakeProcesses({
      4242: { ppid: 99, executable: bundled, args: `${bundled} app-server` },
    });
    expect(await findCodexThreadWriter(HOME, { run: own, daemonPid: 99 })).toEqual({
      kind: "vorteo",
    });
  });

  test("returns nothing when no process can be named", async () => {
    const run = async () => {
      throw Object.assign(new Error("lsof exited 1"), { code: 1 });
    };
    expect(await findCodexThreadWriter(HOME, { run })).toBeNull();
  });
});

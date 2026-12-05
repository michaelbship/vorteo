import { mkdtempSync, realpathSync, rmSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { isolateTestEnvironment } from "./test-environment.js";

const INHERITED = /^(PASEO_AGENT_.*|CLAUDE_CONFIG_DIR|CLAUDECODE|VORTEO_CLAUDE_SIGN_IN)$/;

test("the shared setup leaves no installation home or agent identity from the shell", () => {
  expect(Object.keys(process.env).filter((name) => INHERITED.test(name))).toEqual([]);
  expect(
    Object.keys(process.env).filter(
      (name) => name.startsWith("CLAUDE_CODE_") && name !== "CLAUDE_CODE_OAUTH_TOKEN",
    ),
  ).toEqual([]);
  const home = realpathSync(process.env.PASEO_HOME!);
  expect(home.startsWith(realpathSync(os.tmpdir()) + path.sep)).toBe(true);
  expect(statSync(home).mode & 0o777).toBe(0o700);
});

test("isolation drops inherited identity, keeps the CI credential and makes a private home", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "test-environment-"));
  const env: NodeJS.ProcessEnv = {
    PATH: "/usr/bin",
    PASEO_HOME: "/installed/home",
    PASEO_AGENT_ID: "agent",
    PASEO_AGENT_CWD: "/installed/work",
    CLAUDE_CONFIG_DIR: "/installed/claude",
    CLAUDECODE: "1",
    CLAUDE_CODE_ENTRYPOINT: "cli",
    CLAUDE_CODE_OAUTH_TOKEN: "ci-credential",
    VORTEO_CLAUDE_SIGN_IN: "installed",
    VORTEO_INSTALLATION_CLIENT_CONFIG: "installed",
  };
  try {
    const home = isolateTestEnvironment(env, root);
    expect(env).toEqual({
      PATH: "/usr/bin",
      PASEO_HOME: home,
      CLAUDE_CODE_OAUTH_TOKEN: "ci-credential",
    });
    expect(path.dirname(home)).toBe(realpathSync(root));
    expect(statSync(home).mode & 0o777).toBe(0o700);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { classifyUnitTest } from "./vitest.isolation";

const appDir = fileURLToPath(new URL(".", import.meta.url));
const rootDir = path.resolve(appDir, "../..");
const require = createRequire(import.meta.url);
const vitestEntry = path.join(path.dirname(require.resolve("vitest/package.json")), "vitest.mjs");
const tsgoEntry = path.join(
  path.dirname(require.resolve("@typescript/native-preview/package.json")),
  "bin/tsgo.js",
);

it("the test configuration typechecks with Expo's generated environment declaration", () => {
  const fixtureDir = mkdtempSync(path.join(appDir, ".vitest-expo-env-"));
  try {
    writeFileSync(path.join(fixtureDir, "expo-env.d.ts"), '/// <reference types="expo/types" />\n');
    writeFileSync(
      path.join(fixtureDir, "tsconfig.json"),
      JSON.stringify({
        extends: "../tsconfig.json",
        files: ["../vitest.config.ts", "expo-env.d.ts"],
        include: [],
      }),
    );
    const result = spawnSync(
      process.execPath,
      [tsgoEntry, "--noEmit", "--project", path.join(fixtureDir, "tsconfig.json")],
      { cwd: appDir, encoding: "utf8", timeout: 30_000 },
    );

    expect(result.error).toBeUndefined();
    expect(result.status, result.stdout + result.stderr).toBe(0);
  } finally {
    rmSync(fixtureDir, { recursive: true, force: true });
  }
}, 40_000);

it.each([
  {
    name: "root",
    cwd: rootDir,
    args: ["packages/app/src/screens/workspace/use-mounted-tab-set.test.ts"],
  },
  {
    name: "app",
    cwd: appDir,
    // A page-environment file, so it runs in the shared page project (see vitest.config.ts).
    args: ["--project", "unit-page", "src/screens/workspace/use-mounted-tab-set.test.ts"],
  },
])(
  "$name tests can render React when the shell exports NODE_ENV=production",
  ({ cwd, args }) => {
    const result = spawnSync(process.execPath, [vitestEntry, "run", ...args], {
      cwd,
      env: { ...process.env, NODE_ENV: "production" },
      encoding: "utf8",
      timeout: 30_000,
    });

    expect(result.error).toBeUndefined();
    expect(result.status, result.stdout + result.stderr).toBe(0);
  },
  40_000,
);

// Unit files share a worker's modules. A file that replaces a module would leave it replaced for
// every later file in that worker, so it must get a process of its own.
// The runner takes a file's environment from the first directive in its text, so the directive
// below is assembled at run time; written out, it would put this file in a browser page.
const pageDirective = ["@vitest", "environment jsdom"].join("-");
it.each([
  { source: 'vi.mock("@/runtime/host-runtime", () => ({}));', group: "own-process" },
  { source: 'vitest.mock("./store", factory);', group: "own-process" },
  { source: "vi\n  .doMock('./store')", group: "own-process" },
  { source: "beforeEach(() => vi.resetModules());", group: "own-process" },
  { source: 'vi.mock<typeof import("./x")>(import("./x"), factory);', group: "own-process" },
  { source: `/** ${pageDirective} */\nvi.mock('expo-router');`, group: "own-process" },
  { source: `/**\n * ${pageDirective}\n */\nvi.mocked(load);`, group: "shared-page" },
  { source: "const spy = vi.fn();", group: "shared-node" },
])("a unit file is grouped as $group by what it changes", ({ source, group }) => {
  expect(classifyUnitTest(source)).toBe(group);
});

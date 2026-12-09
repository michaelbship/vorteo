#!/usr/bin/env node
// Compiles a TypeScript project for a package's build script.
// Usage: node scripts/compile-typescript.mjs <the compiler's own arguments>
//
// The classic compiler (tsc) is the default: published packages, CI and the commit hook keep
// its type declarations. VORTEO_BUILD_COMPILER=native selects the native compiler (tsgo), which
// the typecheck scripts already use. The Host release build sets it: a release runs the
// compiled JavaScript, which is byte for byte the same from both compilers, and publishes no
// declarations. The native preview's declarations are not equal to the classic ones (a few lose
// precision or doc comments), so nothing that ships declarations selects it.
// If the native compiler cannot start or exits with an error, the classic one runs instead.
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);

/** The script each compiler is started from, resolved as Node resolves the packages. */
const ENTRY = {
  classic: () => require.resolve("typescript/bin/tsc"),
  native: () =>
    path.join(
      path.dirname(require.resolve("@typescript/native-preview/package.json")),
      "bin/tsgo.js",
    ),
};

/** Runs one compiler in the current folder and returns its exit status. Throws if it cannot start. */
function defaultRun(compiler, args) {
  const result = spawnSync(process.execPath, [ENTRY[compiler](), ...args], { stdio: "inherit" });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

/** Compiles with the compiler the environment selects and returns the exit status to report. */
export function compileTypeScript(
  args,
  { env = process.env, run = defaultRun, log = (message) => console.error(message) } = {},
) {
  if (env.VORTEO_BUILD_COMPILER !== "native") return run("classic", args);
  let reason;
  try {
    const status = run("native", args);
    if (status === 0) return 0;
    reason = `exited with status ${status}`;
  } catch (error) {
    reason = `could not start (${error.message})`;
  }
  log(`compile-typescript: the native compiler ${reason}; compiling with the classic compiler.`);
  return run("classic", args);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  process.exitCode = compileTypeScript(process.argv.slice(2));

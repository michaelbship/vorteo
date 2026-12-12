#!/usr/bin/env node
// Compiles a TypeScript project for a package's build script, and says which compiler did it.
// Usage: node scripts/compile-typescript.mjs <the compiler's own arguments>
//
// The classic compiler (tsc) is the default: published packages, CI and the commit hook keep
// its type declarations. VORTEO_BUILD_COMPILER=native selects the native compiler (tsgo), which
// the typecheck scripts already use. Only the Host release build sets it: a release runs the
// compiled JavaScript, which is byte for byte the same from both compilers. The native
// preview's declarations are not equal to the classic ones (a few lose precision or doc
// comments), so published packages, CI and the commit hook do not select it. A release's own
// declarations come from the native compiler; Dev builds that reuse the Host release's packages
// receive them too.
//
// "Same JavaScript" is a fact about one version, VERIFIED_NATIVE below. Nothing in a build
// compares the two outputs, so the rule for a version bump is: after changing the
// @typescript/native-preview pin, or the compile settings, run
// `node scripts/compare-typescript-compilers.mjs`, and set VERIFIED_NATIVE to the new version
// only when it reports the JavaScript identical. Until then an unverified native compiler is
// not used: the classic one compiles and the record says why.
//
// If the native compiler cannot start or exits with an error, the classic one runs instead.
// Every compile prints one line naming the compiler, its version and any fallback, and adds
// the same as a JSON line to the file named by VORTEO_BUILD_RECORD, which the release build
// points into the release (scripts/installer/host-installation.mjs).
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isMainModule } from "./is-main-module.mjs";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** The native compiler version whose JavaScript was compared with the classic compiler's. */
export const VERIFIED_NATIVE = "7.0.0-dev.20260423.1";

const PACKAGE = { classic: "typescript", native: "@typescript/native-preview" };

/** The script each compiler is started from, resolved as Node resolves the packages. */
const ENTRY = {
  classic: () => require.resolve("typescript/bin/tsc"),
  native: () =>
    path.join(path.dirname(require.resolve(`${PACKAGE.native}/package.json`)), "bin/tsgo.js"),
};

/** The installed version of each compiler; null for one that is not installed. */
function installedVersions() {
  const version = (name) => {
    try {
      return require(`${name}/package.json`).version;
    } catch {
      return null;
    }
  };
  return { classic: version(PACKAGE.classic), native: version(PACKAGE.native) };
}

/** Runs one compiler in the current folder and returns its exit status. Throws if it cannot start. */
function defaultRun(compiler, args) {
  const result = spawnSync(process.execPath, [ENTRY[compiler](), ...args], { stdio: "inherit" });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

/** Adds one compile to the build's record, when the build keeps one. */
function defaultRecord(entry, env) {
  if (env.VORTEO_BUILD_RECORD)
    fs.appendFileSync(env.VORTEO_BUILD_RECORD, `${JSON.stringify(entry)}\n`);
}

/** The project a compile is for, as a path from the repository root. */
function projectOf(args, cwd) {
  const at = args.findIndex((arg) => arg === "-p" || arg === "--project");
  return path.relative(ROOT, path.resolve(cwd, at < 0 ? "." : (args[at + 1] ?? ".")));
}

/** Compiles with the compiler the environment selects and returns the exit status to report. */
export function compileTypeScript(
  args,
  {
    env = process.env,
    cwd = process.cwd(),
    run = defaultRun,
    versions = installedVersions,
    record = (entry) => defaultRecord(entry, env),
    log = (line) => console.log(line),
  } = {},
) {
  const installed = versions();
  const project = projectOf(args, cwd);
  const finish = (compiler, status, fallback) => {
    const version = installed[compiler] ?? "unknown";
    record({
      project,
      compiler,
      version,
      requested: fallback ? "native" : compiler,
      fallback,
      status,
    });
    log(
      `compile-typescript: ${project} compiled by ${compiler} ${version}` +
        (fallback ? `, a FALLBACK: the native compiler ${fallback}` : "") +
        (status === 0 ? "" : ` (exit status ${status})`),
    );
    return status;
  };
  if (env.VORTEO_BUILD_COMPILER !== "native") return finish("classic", run("classic", args), null);
  let reason;
  if (installed.native !== VERIFIED_NATIVE) {
    reason = installed.native
      ? `is version ${installed.native}, not the verified ${VERIFIED_NATIVE}`
      : "is not installed";
  } else {
    try {
      const status = run("native", args);
      if (status === 0) return finish("native", 0, null);
      reason = `exited with status ${status}`;
    } catch (error) {
      reason = `could not start (${error.message})`;
    }
  }
  return finish("classic", run("classic", args), reason);
}

// Compared by real path: a start through a symbolic link must still compile, or a build would
// pass with nothing compiled.
if (isMainModule(import.meta.url)) process.exitCode = compileTypeScript(process.argv.slice(2));

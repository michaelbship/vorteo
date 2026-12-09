#!/usr/bin/env node
// Compiles every project the server build compiles with both TypeScript compilers, into a
// scratch folder, and compares the JavaScript byte for byte.
// Usage: node scripts/compare-typescript-compilers.mjs [--keep]
// Run it after `npm run build:server` (the projects read each other's built declarations), and
// whenever the @typescript/native-preview pin or a compile setting changes. Release builds use
// the native compiler only for the version recorded as VERIFIED_NATIVE in
// scripts/compile-typescript.mjs; raise that only after this script passes for the new version.
// It also refuses a native declaration that imports through the server's "@server/" path
// alias, which nothing outside the server package can resolve.
// Exit status 0: identical. 1: a difference, listed. --keep leaves the scratch folder in place.
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** Every compile `npm run build:server` runs: [folder, project file]. */
export const PROJECTS = [
  ["packages/protocol", "tsconfig.json"],
  ["packages/relay", "tsconfig.json"],
  ["packages/client", "tsconfig.json"],
  ["packages/highlight", "tsconfig.json"],
  ["packages/plugin", "tsconfig.json"],
  ["packages/server", "../../plugins/factory/tsconfig.shared.json"],
  ["packages/server", "tsconfig.server.json"],
  ["packages/server", "tsconfig.scripts.json"],
  ["packages/cli", "tsconfig.json"],
];
const COMPILERS = {
  classic: () => require.resolve("typescript/bin/tsc"),
  native: () =>
    path.join(
      path.dirname(require.resolve("@typescript/native-preview/package.json")),
      "bin/tsgo.js",
    ),
};
const JAVASCRIPT = /\.[cm]?js$/;
const DECLARATION = /\.d\.[cm]?ts$/;

function filesUnder(root) {
  const found = [];
  const walk = (relative) => {
    for (const entry of fs.readdirSync(path.join(root, relative), { withFileTypes: true })) {
      const child = path.join(relative, entry.name);
      if (entry.isDirectory()) walk(child);
      else found.push(child);
    }
  };
  if (fs.existsSync(root)) walk("");
  return found.sort();
}

/** What differs between two compilers' output folders for one project. */
export function compareOutputs(classic, native) {
  const problems = [];
  const digest = (file) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  const scripts = (root) => filesUnder(root).filter((file) => JAVASCRIPT.test(file));
  const classicScripts = scripts(classic);
  const nativeScripts = new Set(scripts(native));
  for (const file of classicScripts) {
    if (!nativeScripts.delete(file)) problems.push(`only the classic compiler wrote ${file}`);
    else if (digest(path.join(classic, file)) !== digest(path.join(native, file)))
      problems.push(`JavaScript differs: ${file}`);
  }
  for (const file of nativeScripts) problems.push(`only the native compiler wrote ${file}`);
  for (const file of filesUnder(native).filter((name) => DECLARATION.test(name)))
    if (/["']@server\//.test(fs.readFileSync(path.join(native, file), "utf8")))
      problems.push(`native declaration imports through the "@server/" alias: ${file}`);
  return { scripts: classicScripts.length, problems };
}

function main() {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "compare-compilers-"));
  const version = (name) => require(`${name}/package.json`).version;
  console.log(
    `Comparing classic ${version("typescript")} with native ${version("@typescript/native-preview")}`,
  );
  let scripts = 0;
  const problems = [];
  try {
    for (const [index, [folder, project]] of PROJECTS.entries()) {
      const out = {};
      for (const [name, entry] of Object.entries(COMPILERS)) {
        out[name] = path.join(scratch, name, String(index));
        const started = Date.now();
        const result = spawnSync(
          process.execPath,
          [entry(), "-p", project, "--incremental", "false", "--outDir", out[name]],
          { cwd: path.join(ROOT, folder), stdio: ["ignore", "inherit", "inherit"] },
        );
        const seconds = ((Date.now() - started) / 1000).toFixed(1);
        console.log(`${folder} ${project}: ${name} ${seconds}s, exit ${result.status}`);
        if (result.status !== 0) problems.push(`${folder} ${project}: the ${name} compiler failed`);
      }
      const compared = compareOutputs(out.classic, out.native);
      scripts += compared.scripts;
      problems.push(...compared.problems.map((problem) => `${folder} ${project}: ${problem}`));
    }
  } finally {
    if (process.argv.includes("--keep")) console.log(`Outputs kept in ${scratch}`);
    else fs.rmSync(scratch, { recursive: true, force: true });
  }
  if (problems.length) {
    console.log(`DIFFERENT: ${problems.length} problem(s) in ${scripts} JavaScript files:`);
    for (const problem of problems) console.log(`  ${problem}`);
    process.exitCode = 1;
  } else {
    console.log(
      `IDENTICAL: ${scripts} JavaScript files are byte for byte the same from both compilers; ` +
        `native ${version("@typescript/native-preview")} may be recorded as VERIFIED_NATIVE.`,
    );
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();

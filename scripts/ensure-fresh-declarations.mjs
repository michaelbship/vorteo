#!/usr/bin/env node
// Rebuild the protocol, client, and plugin declarations that other packages typecheck
// and bundle against, but only when their sources changed since the last successful build
// (or when generated protocol AOT validators are missing/older than protocol sources).
// After a branch switch or git merge, git touches exactly the files that differ, so a stale
// build is caught here before the commit hook or live-dev Metro bundler sees it.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const STAMP = ".vorteo-build-stamp";

/** Each target's build also covers the packages listed in `sources`. */
export const TARGETS = [
  {
    name: "protocol",
    script: "build:protocol",
    stamp: "packages/protocol/dist",
    sources: ["packages/protocol/src", "packages/protocol/codegen", "packages/protocol/scripts"],
    ignoreSourceSubdirs: ["packages/protocol/src/generated", "packages/protocol/codegen/generated"],
    requiredOutputs: [
      "packages/protocol/src/generated/validation/ws-outbound.aot.ts",
      "packages/protocol/src/generated/validation/ws-outbound-schema-metadata.ts",
    ],
  },
  {
    // build:client rebuilds protocol and relay first.
    name: "client",
    script: "build:client",
    stamp: "packages/client/dist",
    sources: [
      "packages/protocol/src",
      "packages/protocol/codegen",
      "packages/protocol/scripts",
      "packages/relay/src",
      "packages/client/src",
    ],
    ignoreSourceSubdirs: ["packages/protocol/src/generated", "packages/protocol/codegen/generated"],
  },
  {
    name: "plugin",
    script: "build:plugin",
    stamp: "packages/plugin/dist",
    sources: ["packages/protocol/src", "packages/plugin/src"],
    ignoreSourceSubdirs: ["packages/protocol/src/generated", "packages/protocol/codegen/generated"],
  },
];

function newestMtime(directory, ignoredDirs = new Set()) {
  if (!existsSync(directory)) return 0;
  let newest = 0;
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (ignoredDirs.has(file)) continue;
      newest = Math.max(newest, newestMtime(file, ignoredDirs));
    } else if (entry.isFile()) {
      newest = Math.max(newest, statSync(file).mtimeMs);
    }
  }
  return newest;
}

/** Names of targets whose sources are newer than their last successful build or required outputs. */
export function staleTargets(root, targets = TARGETS) {
  return targets
    .filter((target) => {
      const stamp = path.join(root, target.stamp, STAMP);
      if (!existsSync(stamp)) return true;
      const ignored = new Set(
        (target.ignoreSourceSubdirs ?? []).map((subdir) => path.join(root, subdir)),
      );
      const newestSource = Math.max(
        ...target.sources.map((source) => newestMtime(path.join(root, source), ignored)),
      );
      const built = statSync(stamp).mtimeMs;
      if (newestSource > built) return true;
      for (const relOutput of target.requiredOutputs ?? []) {
        const outputPath = path.join(root, relOutput);
        if (!existsSync(outputPath)) return true;
        if (newestSource > statSync(outputPath).mtimeMs) return true;
      }
      return false;
    })
    .map((target) => target.name);
}

/** Rebuild what is stale. A client build also refreshes the protocol stamp it rebuilt. */
export function ensureFreshDeclarations(root, run = defaultRun, targets = TARGETS) {
  const stale = staleTargets(root, targets);
  const rebuilt = [];
  const writeStamp = (target) => {
    const dir = path.join(root, target.stamp);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, STAMP), `${new Date().toISOString()}\n`);
  };
  const build = (target) => {
    run(target.script, root);
    writeStamp(target);
    rebuilt.push(target.name);
  };
  const client = targets.find((target) => target.name === "client");
  const protocol = targets.find((target) => target.name === "protocol");
  const plugin = targets.find((target) => target.name === "plugin");
  if (stale.includes("client") && client) {
    build(client);
    if (protocol) writeStamp(protocol);
  } else if (stale.includes("protocol") && protocol) {
    build(protocol);
  }
  if (stale.includes("plugin") && plugin) {
    build(plugin);
  }
  return rebuilt;
}

function defaultRun(script, root) {
  execFileSync("npm", ["run", script], { cwd: root, stdio: ["ignore", "inherit", "inherit"] });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const rebuilt = ensureFreshDeclarations(root);
  if (rebuilt.length) console.log(`Rebuilt stale declarations: ${rebuilt.join(", ")}`);
}

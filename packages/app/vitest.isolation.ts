import fs from "node:fs";
import path from "node:path";

// Unit test files share a worker's loaded modules: each module is imported once per worker
// instead of once per file. The runner keeps a worker only while the next file in line can use
// it, so files are grouped by what they need: plain Node, a browser page, or a fresh process.

/**
 * Calls that replace modules or empty the module registry. In a shared worker a replaced
 * module stays replaced for every later file, so these files are isolated by rule, not by list.
 */
// Ends at a word boundary, not "(", so the typed form `vi.mock<...>(` matches and `vi.mocked` does not.
const MODULE_REGISTRY_CALL = /\bvi\s*\.\s*(?:mock|doMock|unmock|doUnmock|resetModules)\b/;

/** The per-file environment directive, read as the runner reads it: the first match wins. */
const ENVIRONMENT_DIRECTIVE = /@(?:vitest|jest)-environment\s+([\w-]+)\b/;

/**
 * Files that leak other state into a shared worker, each with what it leaks. Prefer fixing
 * the file (restore what it changes) over adding it here.
 */
const OWN_PROCESS_FILES: Readonly<Record<string, string>> = {};

const UNIT_TEST_FILE = /\.(?:test|spec)\.tsx?$/;
const BROWSER_TEST_FILE = /\.browser\.(?:test|spec)\.tsx?$/;

export type UnitTestGroup = "shared-node" | "shared-page" | "own-process";

export interface UnitTestGroups {
  /** Files that share a worker and ask for a browser page. Shared Node files are the rest. */
  readonly sharedPage: readonly string[];
  /** Files that each run in a fresh process. */
  readonly ownProcess: readonly string[];
}

export function classifyUnitTest(source: string): UnitTestGroup {
  if (MODULE_REGISTRY_CALL.test(source)) return "own-process";
  const environment = ENVIRONMENT_DIRECTIVE.exec(source)?.[1] ?? "node";
  return environment === "node" ? "shared-node" : "shared-page";
}

function listUnitTestFiles(appRoot: string, entry: string): string[] {
  if (!fs.statSync(path.join(appRoot, entry)).isDirectory()) return [entry];
  const entries = fs.readdirSync(path.join(appRoot, entry), { recursive: true, encoding: "utf8" });
  return entries
    .filter((name) => UNIT_TEST_FILE.test(name) && !BROWSER_TEST_FILE.test(name))
    .map((name) => path.posix.join(entry, name.split(path.sep).join("/")));
}

/**
 * Groups the unit test files in the given folders (searched in full) and single files. Paths are
 * relative to the app package.
 */
export function groupUnitTestFiles(appRoot: string, entries: readonly string[]): UnitTestGroups {
  const sharedPage: string[] = [];
  const ownProcess: string[] = [];
  for (const file of entries.flatMap((entry) => listUnitTestFiles(appRoot, entry))) {
    const group =
      file in OWN_PROCESS_FILES
        ? "own-process"
        : classifyUnitTest(fs.readFileSync(path.join(appRoot, file), "utf8"));
    if (group === "own-process") ownProcess.push(file);
    else if (group === "shared-page") sharedPage.push(file);
  }
  return { sharedPage: sharedPage.sort(), ownProcess: ownProcess.sort() };
}

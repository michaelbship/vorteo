import { execFileSync, spawn } from "node:child_process";
import { readdir, stat } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const packageRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const pollIntervalMs = 1000;

export const GENERATED_AOT_OUTPUTS = [
  "src/generated/validation/ws-outbound.aot.ts",
  "src/generated/validation/ws-outbound-schema-metadata.ts",
];

let currentFingerprint = "";
let generateInFlight = false;
let generateAgain = false;

async function collectSourceFiles(dir, protocolSrcDir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];

  for (const entry of entries) {
    const filePath = join(dir, entry.name);
    const relativePath = relative(protocolSrcDir, filePath);
    const parts = relativePath.split(sep);

    if (parts[0] === "generated") {
      continue;
    }

    if (entry.isDirectory()) {
      files.push(...(await collectSourceFiles(filePath, protocolSrcDir)));
      continue;
    }

    if (entry.isFile() && entry.name.endsWith(".ts")) {
      files.push(filePath);
    }
  }

  return files;
}

async function generatorInputs(root) {
  const src = join(root, "src");
  const files = await collectSourceFiles(src, src);
  for (const name of ["codegen/schemas.ts", "scripts/generate-validation-aot.mjs"]) {
    const file = join(root, name);
    try {
      await stat(file);
      files.push(file);
    } catch (error) {
      // Isolated test fixtures can omit the compiler and schema entry point.
      if (error.code !== "ENOENT") throw error;
    }
  }
  return files;
}

async function fingerprintSources(root = packageRoot) {
  const files = await generatorInputs(root);
  const stats = await Promise.all(
    files.sort().map(async (file) => {
      const fileStat = await stat(file);
      return `${relative(root, file)}:${fileStat.mtimeMs}:${fileStat.size}`;
    }),
  );

  return stats.join("\n");
}

/**
 * True when any generated AOT validator file is missing or older than a non-generated protocol
 * source file, schema entry point or generator script. Ensures startup after git pull/merge/checkout
 * never leaves ws-outbound.aot.ts out of sync with ws-outbound-schema-metadata.ts.
 */
export async function isGeneratedAotStale(root = packageRoot) {
  const outputMtimes = [];
  for (const relOutput of GENERATED_AOT_OUTPUTS) {
    try {
      const info = await stat(join(root, relOutput));
      outputMtimes.push(info.mtimeMs);
    } catch {
      return true;
    }
  }
  const oldestOutputMtime = Math.min(...outputMtimes);

  for (const file of await generatorInputs(root)) {
    const info = await stat(file);
    if (info.mtimeMs > oldestOutputMtime) {
      return true;
    }
  }
  return false;
}

function runGenerateSync(root = packageRoot) {
  const npmCommand = process.platform === "win32" ? "npm.cmd" : "npm";
  execFileSync(npmCommand, ["run", "generate:validators"], {
    cwd: root,
    stdio: "inherit",
  });
}

function runGenerate() {
  if (generateInFlight) {
    generateAgain = true;
    return;
  }

  generateInFlight = true;
  const npmCommand = process.platform === "win32" ? "npm.cmd" : "npm";
  const child = spawn(npmCommand, ["run", "generate:validators"], {
    cwd: packageRoot,
    stdio: "inherit",
  });

  child.on("exit", (code, signal) => {
    generateInFlight = false;
    if (code !== 0) {
      console.error(
        signal
          ? `validation AOT generation stopped by ${signal}`
          : `validation AOT generation failed with exit code ${code}`,
      );
    }

    if (generateAgain) {
      generateAgain = false;
      runGenerate();
    }
  });
}

async function poll() {
  try {
    const nextFingerprint = await fingerprintSources();
    if (currentFingerprint && nextFingerprint !== currentFingerprint) {
      runGenerate();
    }
    currentFingerprint = nextFingerprint;
  } catch (error) {
    console.error("validation AOT watcher failed to scan protocol sources", error);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (await isGeneratedAotStale(packageRoot)) {
    console.log("Generated validation AOT files are stale; regenerating before watching...");
    runGenerateSync(packageRoot);
  }
  currentFingerprint = await fingerprintSources();
  console.log("Watching protocol schema sources for validation AOT changes...");
  setInterval(poll, pollIntervalMs);
}

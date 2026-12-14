// Read, group and acknowledge live browser console errors captured in Metro's live-dev log.
// Works across every Lab installation footprint (macOS, Linux, custom install root).
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

const WEB_ERROR_PREFIX = /^Web\s+ERROR\s+(.*)$/;
const LOG_BOUNDARY =
  /^(?:Web\s+(?:LOG|WARN|ERROR|Bundled)\b|\[tsc\]|\[validation\]|\d{1,2}:\d{2}:\d{2}\s+[AP]M\s+-)/;
const BUNDLE_MARKER = /^Web\s+Bundled\b/;
const MAX_ENTRY_LINES = 40;
const MAX_SAMPLE_LINES = 16;
const MAX_SAMPLE_CHARS = 1500;
const MAX_MESSAGE_CHARS = 240;

function readJson(file, fallback) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

/**
 * Locates the coordinator's live-dev Metro log across any Lab installation footprint:
 * 1. Explicit VORTEO_LIVE_DEV_LOG override (for tests or custom layouts)
 * 2. `<host>/coordinator.json` stateDir -> `<stateDir>/live-dev/metro.log`
 * 3. Standard fallback `<host>/state/coordinator/live-dev/metro.log`
 */
export function resolveMetroLog(paths, env = process.env) {
  const override = env.VORTEO_LIVE_DEV_LOG?.trim();
  if (override) return path.resolve(override);
  const hostRoot = path.dirname(paths.root);
  const coordinator = readJson(path.join(hostRoot, "coordinator.json"), null);
  const stateDir =
    typeof coordinator?.stateDir === "string" && coordinator.stateDir.trim()
      ? coordinator.stateDir.trim()
      : path.join(hostRoot, "state", "coordinator");
  return path.join(stateDir, "live-dev", "metro.log");
}

export function cursorPath(paths) {
  return path.join(paths.root, "console-errors-cursor.json");
}

function normalizeSignature(firstLine) {
  return firstLine
    .replace(/https?:\/\/[^\s)]+\.bundle(?::\d+){0,2}/g, "<bundle>")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_MESSAGE_CHARS);
}

function formatSample(lines) {
  const trimmed = lines
    .slice(0, MAX_SAMPLE_LINES)
    .map((line) => line.trimEnd())
    .join("\n")
    .trim();
  return trimmed.length > MAX_SAMPLE_CHARS ? `${trimmed.slice(0, MAX_SAMPLE_CHARS - 1)}…` : trimmed;
}

/**
 * Parses multiline `Web  ERROR  ...` records from Metro's stdout/stderr log and groups identical
 * errors so agents can see every distinct browser console error with counts and stack frames.
 */
export function parseMetroConsoleErrors(text, baseLine = 1, options = {}) {
  const lines = text.split(/\r?\n/);
  let lastBundleLine = -1;
  const rawEntries = [];

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (BUNDLE_MARKER.test(line)) {
      lastBundleLine = index;
      continue;
    }
    const match = WEB_ERROR_PREFIX.exec(line);
    if (!match) continue;
    const first = match[1].trim();
    const collected = [first];
    let nextIndex = index + 1;
    while (
      nextIndex < lines.length &&
      collected.length < MAX_ENTRY_LINES &&
      !LOG_BOUNDARY.test(lines[nextIndex])
    ) {
      collected.push(lines[nextIndex]);
      nextIndex += 1;
    }
    rawEntries.push({
      lineNumber: baseLine + index,
      relativeLine: index,
      first,
      lines: collected,
    });
    index = nextIndex - 1;
  }

  const filtered = options.sinceBundle
    ? rawEntries.filter((entry) => entry.relativeLine > lastBundleLine)
    : rawEntries;

  const grouped = new Map();
  let sinceLastBundleCount = 0;

  for (const entry of filtered) {
    const afterBundle = entry.relativeLine > lastBundleLine;
    if (afterBundle) sinceLastBundleCount += 1;
    const key = normalizeSignature(entry.first);
    if (!key) continue;
    const existing = grouped.get(key);
    if (existing) {
      existing.count += 1;
      if (afterBundle) existing.sinceLastBundle += 1;
      existing.lastLine = entry.lineNumber;
      existing.sample = formatSample(entry.lines);
    } else {
      grouped.set(key, {
        message: entry.first.slice(0, MAX_MESSAGE_CHARS),
        count: 1,
        sinceLastBundle: afterBundle ? 1 : 0,
        lastLine: entry.lineNumber,
        sample: formatSample(entry.lines),
      });
    }
  }

  const errors = [...grouped.values()].sort((a, b) => b.lastLine - a.lastLine);
  return {
    totalCount: filtered.length,
    uniqueCount: errors.length,
    sinceLastBundleCount,
    errors,
  };
}

function countLinesBefore(buffer, offset) {
  if (offset <= 0) return 1;
  let count = 1;
  for (let index = 0; index < offset && index < buffer.length; index += 1) {
    if (buffer[index] === 0x0a) count += 1;
  }
  return count;
}

export function readLiveConsoleErrors(paths, options = {}) {
  const env = options.env ?? process.env;
  const logFile = resolveMetroLog(paths, env);
  if (!existsSync(logFile)) {
    return {
      available: false,
      logFile,
      cursorOffset: 0,
      fileSize: 0,
      totalCount: 0,
      uniqueCount: 0,
      sinceLastBundleCount: 0,
      errors: [],
    };
  }
  const buffer = readFileSync(logFile);
  const fileSize = buffer.length;
  const saved = readJson(cursorPath(paths), null);
  const validCursor =
    !options.all &&
    saved &&
    saved.logFile === logFile &&
    typeof saved.offset === "number" &&
    saved.offset >= 0 &&
    saved.offset <= fileSize;
  const offset = validCursor ? saved.offset : 0;
  const baseLine = countLinesBefore(buffer, offset);
  const slice = offset > 0 ? buffer.subarray(offset).toString("utf8") : buffer.toString("utf8");
  const parsed = parseMetroConsoleErrors(slice, baseLine, {
    sinceBundle: Boolean(options.sinceBundle),
  });
  return {
    available: true,
    logFile,
    cursorOffset: offset,
    fileSize,
    ...parsed,
  };
}

export function acknowledgeLiveConsoleErrors(paths, options = {}) {
  const env = options.env ?? process.env;
  const logFile = resolveMetroLog(paths, env);
  const fileSize = existsSync(logFile) ? statSync(logFile).size : 0;
  const record = {
    logFile,
    offset: fileSize,
    acknowledgedAt: new Date().toISOString(),
  };
  mkdirSync(paths.root, { recursive: true });
  writeFileSync(cursorPath(paths), `${JSON.stringify(record, null, 2)}\n`);
  return { acknowledged: true, ...record };
}

export function summarizeLiveConsoleErrors(paths, options = {}) {
  const report = readLiveConsoleErrors(paths, options);
  return {
    available: report.available,
    unreadCount: report.totalCount,
    uniqueCount: report.uniqueCount,
    sinceLastBundleCount: report.sinceLastBundleCount,
    latestMessage: report.errors[0]?.message ?? null,
  };
}

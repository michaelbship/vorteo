#!/usr/bin/env node
// Runs heavy work (server builds, full typechecks, browser or whole-package
// suites, dependency installs) through one machine-wide slot.
//
//   node scripts/heavy-job.mjs run [--label <text>] [--priority low|normal|high] -- <command> [args...]
//   node scripts/heavy-job.mjs status [--json]
//   node scripts/heavy-job.mjs recover --confirm <record> --docker <path> --socket <path>
//
// Foreground commands only: the slot follows the original job process group.
// Daemonizing or moving descendants into another session/group is unsupported.
//
// Tickets determine polling order; an atomic directory rename grants the slot.
// A populated slot cannot be overwritten. Ownership follows process identity
// and the job process group, so wrapper death does not release a running job.
// Ticket rewrites use atomic replacement so polling never misses a running job.
//
// Waiters go by priority class, then arrival, then pid. The ticket filename
// alone carries that order, so copies of this script from before priorities
// existed, which sort the same directory by name, agree with this one. A
// priority reorders waiters only: a running job is never displaced. Normal
// tickets, old and new, stay strictly first come, first served: only a low
// ticket ages, into normal at its own arrival time, and high is only declared.
//
// The holder starts only when memory allows: critical kernel memory pressure,
// low free memory or active swapping defers the start with the reason shown.
// Load average is deliberately not consulted; background virtual machines and
// agents keep it high without starving memory.
//
// The command runs under `taskpolicy -b` on macOS, which moves it to efficiency
// cores and throttles its I/O, and under `nice -n 10` everywhere. Test worker
// counts are capped unless the caller already set them.
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { isMainModule } from "./is-main-module.mjs";

const POLL_MS = Number(process.env.VORTEO_HEAVY_POLL_MS) || 5_000;
// kern.memorystatus_vm_pressure_level: 1 normal, 2 warn, 4 critical. Warn is
// routine on a busy 64 GB machine with half its memory free, so only critical defers.
const CRITICAL_PRESSURE = 4;
const MIN_FREE_PERCENT = 10;
const MAX_SWAPOUT_BYTES_PER_SECOND = 1024 * 1024;
export const TEST_WORKER_CAPS = { VITEST_MAX_WORKERS: "2", E2E_WORKERS: "1" };
// Lowest to highest. A caller may declare the first three; urgent is reserved
// for a later daemon grant and is never declared or reached by waiting.
const PRIORITIES = ["low", "normal", "high", "urgent"];
const DECLARABLE = new Set(PRIORITIES.slice(0, 3));
// Normal keeps the name every earlier copy writes, so their tickets are normal.
// "!" guards < "+" prefixes < digits < letters in the plain sort all copies use.
const PRIORITY_PREFIX = { urgent: "+0-urgent-", high: "+1-high-", normal: "", low: "low-" };
const TICKET_NAME = /^(\+0-urgent-|\+1-high-|low-|)(\d{15})-(\d+)\.json$/;
// How long a low waiter waits before it counts as normal. The override is for tests.
export const AGE_STEP_MS = Number(process.env.VORTEO_HEAVY_AGE_MS) || 20 * 60 * 1000;

function canonicalDir(dir) {
  try {
    return fs.realpathSync(dir);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return path.resolve(dir);
  }
}

export function defaultQueueDir(env = process.env) {
  return canonicalDir(
    env.VORTEO_HEAVY_QUEUE_DIR ||
      path.join(os.homedir(), ".local", "share", "vorteo-host", "state", "heavy-jobs"),
  );
}

export function defaultGateMarker(env = process.env) {
  return (
    env.VORTEO_BUILDS_GATE_MARKER ||
    path.join(os.homedir(), ".local", "share", "vorteo-host", "state", "builds-gate-running.json")
  );
}

export function processAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

let bootIdentity;
function bootId() {
  if (bootIdentity) return bootIdentity;
  bootIdentity =
    process.platform === "linux"
      ? fs.readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim()
      : execFileSync("sysctl", ["-n", "kern.bootsessionuuid"], { encoding: "utf8" }).trim();
  return bootIdentity;
}

export function processIdentity(pid, { forStatus = false } = {}) {
  if (!processAlive(pid)) return null;
  try {
    const result = execFileSync("ps", ["-o", "stat=,lstart=", "-p", String(pid)], {
      encoding: "utf8",
      env: { ...process.env, LC_ALL: "C" },
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (!result || result.startsWith("Z")) return null;
    const start = result.replace(/^\S+\s+/, "");
    const statusStart = forStatus ? statusProcessStart(pid) : undefined;
    return { pid, boot: bootId(), start, statusStart };
  } catch (error) {
    if (error.status === 1) return null;
    throw error;
  }
}

// The existing ticket start stays in its original format for older queue wrappers.
function statusProcessStart(pid) {
  try {
    return (
      execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], {
        encoding: "utf8",
        env: { ...process.env, LC_ALL: "C", TZ: "UTC0" },
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 1_000,
      }).trim() || undefined
    );
  } catch {
    return undefined;
  }
}

export function identityAlive(identity) {
  if (!identity || identity.boot !== bootId()) return false;
  const current = processIdentity(identity.pid);
  if (current && current.start !== identity.start) return false;
  if (!identity.group) return current !== null;
  // A process group keeps its ID until its last member exits, even if the
  // original leader dies. A new leader with a different start time is reuse.
  // Foreground-only contract: descendants that daemonize or call setsid leave
  // this group and do not retain the slot. We do not follow escaped processes.
  const groups = execFileSync("ps", ["-axo", "pgid=,stat="], { encoding: "utf8" });
  return groups.split("\n").some((line) => {
    const [pgid, state] = line.trim().split(/\s+/);
    return Number(pgid) === identity.pid && !state.startsWith("Z");
  });
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function ticketName(queuedAt, pid, priority = "normal") {
  // Zero-padded arrival time sorts lexically; the pid breaks same-millisecond ties.
  return `${PRIORITY_PREFIX[priority]}${String(queuedAt).padStart(15, "0")}-${pid}.json`;
}

/** The priority class a ticket's filename places it in, or null for a guard or foreign file. */
export function ticketPriority(file) {
  const match = TICKET_NAME.exec(path.basename(file));
  return match ? PRIORITIES.find((name) => PRIORITY_PREFIX[name] === match[1]) : null;
}

/** Picks the declared priority: the argument, else VORTEO_HEAVY_PRIORITY, else normal. Throws on a bad value. */
export function declaredPriority(argument, env = process.env) {
  const fromEnv = env.VORTEO_HEAVY_PRIORITY || undefined;
  const value = argument ?? fromEnv ?? "normal";
  const origin = argument === undefined ? "VORTEO_HEAVY_PRIORITY" : "--priority";
  if (value === "urgent") {
    throw new Error(
      `${origin} urgent is refused: urgent priority is reserved and cannot be declared by the caller. Use low, normal or high.`,
    );
  }
  if (!DECLARABLE.has(value)) {
    throw new Error(`${origin} must be low, normal or high, not ${JSON.stringify(value)}.`);
  }
  return value;
}

/** Reads `--priority <value>` or `--priority=<value>` from the options before `--`. Throws on any other form. */
export function priorityArgument(options) {
  let value;
  for (let index = 0; index < options.length; index += 1) {
    const option = options[index];
    if (option === "--label") {
      index += 1;
    } else if (option.startsWith("--priority")) {
      if (value !== undefined) throw new Error("--priority was given more than once.");
      if (option === "--priority") {
        index += 1;
        if (index >= options.length) throw new Error("--priority needs a value.");
        value = options[index];
      } else if (option.startsWith("--priority=")) {
        value = option.slice("--priority=".length);
      } else {
        throw new Error(`unknown option ${option}; use --priority low|normal|high.`);
      }
    }
  }
  return value;
}

/**
 * Renames a waiter's own ticket to the place it is due and returns its path.
 * The arrival time and pid in the name never change.
 *
 * - A low ticket becomes normal once it has waited `step`, and so sorts by its
 *   original arrival among normal tickets. Normal never ages and nothing ages
 *   into high, so normal tickets from copies that cannot age are never passed
 *   by one that arrived after them, except by a declared high.
 * - A high ticket waits under its normal name while an earlier ticket from the
 *   3 November protocol is live and unstarted. Those callers take no slot
 *   claim: one that saw itself first may be about to start, and it cannot see
 *   a ticket that jumps ahead afterwards. Arrival order is what it relied on.
 *   For the same reason a low ticket does not age past such a ticket.
 *
 * One rename(2): the ticket exists under exactly one name at every instant,
 * including if the waiter dies here, and a dead waiter's ticket is pruned
 * under either name.
 */
export function placeTicket(
  file,
  { declared = "normal", now = Date.now(), step = AGE_STEP_MS, queue = [] } = {},
) {
  const match = TICKET_NAME.exec(path.basename(file));
  if (!match || (declared !== "low" && declared !== "high")) return file;
  const arrival = Number(match[2]);
  const name = (priority) => ticketName(arrival, match[3], priority);
  const normal = name("normal");
  const preSlot = queue
    .filter((entry) => !entry.gate && !entry.identity && !entry.startedAt)
    .filter((entry) => ticketPriority(entry.file) === "normal")
    .map((entry) => path.basename(entry.file));
  let target = path.basename(file);
  if (declared === "high") {
    target = preSlot.some((other) => other < normal) ? normal : name("high");
  } else if (target === name("low") && now - arrival >= step) {
    if (!preSlot.some((other) => other > normal)) target = normal;
  }
  if (target === path.basename(file)) return file;
  const next = path.join(path.dirname(file), target);
  try {
    fs.renameSync(file, next);
  } catch (error) {
    if (error.code === "ENOENT") return file;
    throw error;
  }
  return next;
}

function ticketNames(dir) {
  try {
    return fs.readdirSync(dir).filter((name) => name.endsWith(".json"));
  } catch {
    return [];
  }
}

/** Replaces a ticket atomically so a concurrent reader sees the old or new content, never neither. */
function writeTicket(file, ticket) {
  const temp = `${file}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(ticket));
  fs.renameSync(temp, file);
}

/** Adds a ticket and returns its path. Ticket order is advisory, not a lock. */
export function enqueue(
  dir,
  {
    label,
    pid = process.pid,
    now = Date.now(),
    identity,
    priority = "normal",
    agentId = process.env.PASEO_AGENT_ID || undefined,
  } = {},
) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(canonicalDir(dir), ticketName(now, pid, priority));
  writeTicket(file, {
    pid,
    label: label || "heavy job",
    cwd: process.cwd(),
    queuedAt: now,
    // The Vorteo thread that started the job, so the Build queue card can name and open it.
    agentId,
    identity,
    // What the caller asked for. The filename holds the class it currently waits in.
    priority,
    prioritySource: "declared",
  });
  return file;
}

function removeEmptySlot(slot) {
  try {
    fs.rmdirSync(slot);
  } catch (error) {
    if (!["ENOENT", "ENOTEMPTY", "EEXIST"].includes(error.code)) throw error;
  }
}

/** Atomically claims the slot; returns a release function, or null when held. */
export function acquireSlot(
  dir,
  { pid = process.pid, identity = processIdentity, live = identityAlive, ticket } = {},
) {
  dir = canonicalDir(dir);
  // Older readers compare this absolute path with the ticket in the real queue.
  if (ticket) ticket = path.join(canonicalDir(path.dirname(ticket)), path.basename(ticket));
  if (nativeRunExists(dir)) return null;
  const slot = path.join(dir, ".slot");
  const candidate = fs.mkdtempSync(path.join(dir, `.claim-${pid}-`));
  const owner = `${pid}-${path.basename(candidate)}`;
  const entries = [owner];
  const wrapper = identity(pid);
  function publish(directory, name, processId) {
    const guard = `!${name}.json`;
    writeTicket(path.join(directory, name), { identity: processId, guard });
    if (ticket && directory === slot) {
      writeTicket(path.join(dir, guard), {
        ...readJson(ticket),
        pid: processId.pid,
        identity: processId,
        startedAt: Date.now(),
        slotGuard: true,
        originTicket: ticket,
      });
    }
  }
  // Populate before the atomic rename. Publishing child ownership later uses a
  // separate immutable entry: a stale wrapper snapshot cannot erase its child.
  publish(candidate, owner, wrapper);
  try {
    let owners = [];
    try {
      owners = fs.readdirSync(slot);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    for (const name of owners) {
      const previous = readJson(path.join(slot, name));
      // Pre-review claims had no identity payload. A real caller also owns a
      // ticket; an isolated PID-shaped file is not evidence of a running job.
      const oldPid = Number.parseInt(name, 10);
      const oldTicket = ticketNames(dir).some(
        (file) => readJson(path.join(dir, file))?.pid === oldPid,
      );
      const running = previous ? live(previous.identity) : oldTicket && processAlive(oldPid);
      if (!running) {
        fs.rmSync(path.join(slot, name), { force: true });
        if (previous?.guard) fs.rmSync(path.join(dir, previous.guard), { force: true });
      }
    }
    removeEmptySlot(slot);
    try {
      fs.renameSync(candidate, slot);
    } catch (error) {
      if (["ENOTEMPTY", "EEXIST"].includes(error.code)) return null;
      throw error;
    }
    if (ticket) {
      const guard = `!${owner}.json`;
      writeTicket(path.join(dir, guard), {
        ...readJson(ticket),
        pid: wrapper.pid,
        identity: wrapper,
        startedAt: Date.now(),
        slotGuard: true,
        originTicket: ticket,
      });
    }
    const release = () => {
      for (const name of entries) {
        const held = readJson(path.join(slot, name));
        // An exception in the wrapper also triggers exit cleanup. Leave the
        // child's entry and guard intact until the actual group has finished.
        if (name !== owner && live(held?.identity)) continue;
        fs.rmSync(path.join(slot, name), { force: true });
        if (held?.guard) fs.rmSync(path.join(dir, held.guard), { force: true });
      }
      removeEmptySlot(slot);
    };
    release.addChild = (child) => {
      const name = `${child.pid}-${owner}`;
      publish(slot, name, child);
      entries.push(name);
    };
    return release;
  } finally {
    fs.rmSync(candidate, { recursive: true, force: true });
  }
}

/** Live tickets in grant order, with the Builds gate marker first when live. Prunes dead tickets. */
export function readQueue(dir, { gateMarker = defaultGateMarker(), alive = processAlive } = {}) {
  dir = canonicalDir(dir);
  const gate = readJson(gateMarker);
  const first =
    gate && alive(gate.pid)
      ? [
          {
            file: gateMarker,
            pid: gate.pid,
            label: "Builds install gate",
            gate: true,
            buildsGateStartedAt: gate.startedAt,
          },
        ]
      : [];
  const native = observeNativeRun(dir);
  if (native) {
    first.push({
      file: nativeRunPath(dir),
      pid: native.run?.owner?.pid,
      label: "Factory gate recovery",
      gate: true,
      native,
    });
  }
  // A waiter gaining a class renames its ticket. A name that was listed and is
  // gone before it is read may be that waiter mid-move, so list again instead
  // of ranking the caller as if the waiter had left. The pass limit only bounds
  // a directory that keeps changing; the atomic slot claim still decides.
  for (let pass = 1; ; pass += 1) {
    const entries = [...first];
    let moved = false;
    for (const name of ticketNames(dir).sort()) {
      const file = path.join(dir, name);
      const ticket = readJson(file);
      if (!ticket) {
        moved ||= !fs.existsSync(file);
        continue;
      }
      const running = ticket.identity ? identityAlive(ticket.identity) : alive(ticket.pid);
      if (running) entries.push({ file, ...ticket });
      else fs.rmSync(file, { force: true });
    }
    if (!moved || pass === 3) return entries;
  }
}

const nativeReservations = new Set();
const nativeRunPath = (dir) => path.join(dir, ".factory-heavy-run");
const guardPollMs = 100;
const damagedRunGraceMs = 10_000;
const runLimit = 16 * 1024;
const containerId = /^[a-f0-9]{64}$/u;

function nativeRunExists(dir) {
  return !!fs.lstatSync(nativeRunPath(dir), { throwIfNoEntry: false });
}

function syncDirectory(dir) {
  const fd = fs.openSync(dir, "r");
  try {
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

function observingKey(stat) {
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(":");
}

function parseRunRecord(data) {
  try {
    const value = JSON.parse(data.toString("utf8"));
    if (value && typeof value === "object" && !Array.isArray(value)) return value;
  } catch {
    // Invalid bytes still identify this exact file for explicit recovery.
  }
}

// Read the exact file generation without following links or blocking on a special file.
function observeNativeRun(dir) {
  const file = nativeRunPath(dir);
  const stat = () => fs.lstatSync(file, { bigint: true });
  try {
    const named = stat();
    const seenAt = Number(named.mtimeMs);
    if (!named.isFile()) return { seenAt };
    const fd = fs.openSync(
      file,
      fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK,
    );
    try {
      const before = fs.fstatSync(fd, { bigint: true });
      const key = observingKey(named);
      if (observingKey(before) !== key) return { seenAt };
      const bytes = Buffer.alloc(runLimit + 1);
      const length = fs.readSync(fd, bytes, 0, bytes.length, 0);
      if (observingKey(fs.fstatSync(fd, { bigint: true })) !== key || observingKey(stat()) !== key)
        return { seenAt };
      const data = bytes.subarray(0, length);
      const fingerprint = createHash("sha256").update(key).update(data).digest("hex");
      const run =
        BigInt(length) === before.size && length <= runLimit ? parseRunRecord(data) : undefined;
      return { run, fingerprint, seenAt };
    } finally {
      fs.closeSync(fd);
    }
  } catch (error) {
    if (error.code === "ENOENT") return null;
    return { seenAt: null };
  }
}

function hasOwnerIdentity(owner) {
  return (
    Number.isSafeInteger(owner?.pid) &&
    owner.pid > 0 &&
    typeof owner.boot === "string" &&
    Boolean(owner.boot) &&
    typeof owner.start === "string" &&
    Boolean(owner.start)
  );
}

function validNativeRun(run) {
  return (
    hasOwnerIdentity(run?.owner) &&
    typeof run?.token === "string" &&
    Boolean(run.token) &&
    typeof run.engine === "string" &&
    Boolean(run.engine) &&
    containerId.test(run.container)
  );
}

function mayRecoverNativeRun(dir, observed, allowDamaged, now = Date.now()) {
  const { run, seenAt } = observed;
  if (hasOwnerIdentity(run?.owner) && run.abandoned !== true && identityAlive(run.owner))
    return false;
  if (validNativeRun(run)) return true;
  if (!allowDamaged || seenAt === null || now - seenAt < damagedRunGraceMs) return false;
  // The native daemon publishes and abandons the marker while holding the wrapper
  // slot. An old or damaged marker cannot tell us whether that writer is alive.
  // Group entries are the surviving guard, which must stay until recovery succeeds.
  const slot = path.join(dir, ".slot");
  let names;
  try {
    names = fs.readdirSync(slot);
  } catch (error) {
    if (error.code === "ENOENT") return true;
    throw error;
  }
  return names.every((name) => {
    const owner = readJson(path.join(slot, name))?.identity;
    return hasOwnerIdentity(owner) && (owner.group === true || !identityAlive(owner));
  });
}

async function keepNativeRun(dir, token) {
  for (;;) {
    const observed = observeNativeRun(dir);
    if (!observed) return;
    const current = observed.run;
    if (validNativeRun(current) && current.token !== token) return;
    await new Promise((resolve) => setTimeout(resolve, guardPollMs));
  }
}

export async function recoverNativeHeavyJob(inspect, dir = defaultQueueDir()) {
  dir = canonicalDir(dir);
  const observed = observeNativeRun(dir);
  if (!observed?.fingerprint || !mayRecoverNativeRun(dir, observed, false)) return;
  await clearObservedNativeRun(dir, observed.fingerprint, ({ run }) => inspect(run));
}

async function clearObservedNativeRun(dir, fingerprint, inspect, allowDamaged = false) {
  const file = nativeRunPath(dir);
  // The guard intentionally retains the ordinary slot while an orphan is reconciled.
  const recovery = path.join(dir, ".factory-heavy-recovery");
  fs.mkdirSync(recovery, { mode: 0o700, recursive: true });
  const release = acquireSlot(recovery);
  if (!release) return false;
  try {
    const observed = observeNativeRun(dir);
    if (observed?.fingerprint !== fingerprint || !mayRecoverNativeRun(dir, observed, allowDamaged))
      return false;
    if (!(await inspect(observed))) return false;
    const current = observeNativeRun(dir);
    if (current?.fingerprint !== fingerprint || !mayRecoverNativeRun(dir, current, allowDamaged))
      return false;
    fs.unlinkSync(file);
    syncDirectory(dir);
    // Give existing queue clients a chance to see the retained process exit.
    const guard = observed.run?.guard;
    for (
      let attempt = 0;
      attempt < 20 && hasOwnerIdentity(guard) && identityAlive(guard);
      attempt++
    ) {
      await new Promise((resolve) => setTimeout(resolve, guardPollMs));
    }
    refreshQueueStatus(dir);
    return true;
  } finally {
    release();
  }
}

function nativeRunDetails(observed, now = Date.now()) {
  const { run, seenAt } = observed;
  const since = Number.isSafeInteger(run?.boundAt) ? run.boundAt : seenAt;
  const age = since === null ? "unknown" : `${Math.max(0, Math.floor((now - since) / 1000))}s`;
  const pid = (identity) => (Number.isSafeInteger(identity?.pid) ? identity.pid : "unknown");
  const container = containerId.test(run?.container) ? run.container : "unknown";
  const engine = typeof run?.engine === "string" ? JSON.stringify(run.engine) : "unknown";
  return `owner pid ${pid(run?.owner)}, guard pid ${pid(run?.guard)}, container ${container}, age ${age}, engine ${engine}`;
}

function nativeRunStatus(observed) {
  console.log(`   ${nativeRunDetails(observed)}`);
  console.log(
    "   If the original engine was retired or replaced, or the marker cannot be read safely, see 'Recover a native Factory gate slot' in docs/development.md.",
  );
  if (!observed.fingerprint) {
    console.log("   Record could not be read safely. Rerun status before attempting recovery.");
    return;
  }
  const damaged = !validNativeRun(observed.run);
  console.log(
    `   Recover: node scripts/heavy-job.mjs recover --confirm ${observed.fingerprint} --docker "/path/to/docker" --socket "/path/to/docker.sock"${damaged ? ' --engine "verified-engine-id"' : ""}`,
  );
  if (damaged)
    console.log("   Damaged record. Wait at least 10s and use the original Docker engine.");
}

function verifyContainerAbsent(observed, { docker, socket, engine }) {
  const run = observed.run;
  const intact = validNativeRun(run);
  const expectedEngine = intact ? run.engine : engine;
  if (!expectedEngine || (run?.engine && run.engine !== expectedEngine)) return false;
  function query(args) {
    return execFileSync(docker, ["--host", `unix://${socket}`, ...args], {
      env: { PATH: "/usr/bin:/bin", LANG: "C" },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 30_000,
      maxBuffer: runLimit,
    }).trim();
  }
  const currentEngine = () => query(["info", "--format", "{{.ID}}"]);
  const listed = (filter) =>
    query(["ps", "--all", "--no-trunc", "--filter", filter, "--format", "{{.ID}}"]);
  // Docker inspect exits nonzero for both an absent container and engine failures.
  // An empty successful list on the original engine distinguishes those cases.
  try {
    if (currentEngine() !== expectedEngine) return false;
    if (containerId.test(run?.container) && listed(`id=${run.container}`)) return false;
    if (!intact && listed("name=vorteo-factory-gate-")) return false;
    return currentEngine() === expectedEngine;
  } catch {
    return false;
  }
}

async function recoverCommand(args) {
  const { values } = parseArgs({
    args,
    options: {
      confirm: { type: "string" },
      docker: { type: "string" },
      socket: { type: "string" },
      engine: { type: "string" },
    },
  });
  if (
    !containerId.test(values.confirm) ||
    !path.isAbsolute(values.docker ?? "") ||
    !path.isAbsolute(values.socket ?? "")
  ) {
    throw new Error(
      "Use the confirmation from status and absolute Docker binary and socket paths.",
    );
  }
  const cleared = await clearObservedNativeRun(
    defaultQueueDir(),
    values.confirm,
    (observed) => {
      console.log(`Factory gate recovery: ${nativeRunDetails(observed)}`);
      return verifyContainerAbsent(observed, values);
    },
    true,
  );
  if (!cleared) {
    console.error(
      "Factory gate marker retained. Check status, owner activity and the original Docker engine.",
    );
    return 1;
  }
  console.log("Factory gate marker cleared. The guard can exit and the queue can resume.");
  return 0;
}

/** Reserve the normal heavy slot for daemon-owned work without joining the waiting queue. */
export async function tryReserveHeavyJob({
  dir = defaultQueueDir(),
  gateMarker = defaultGateMarker(),
  memory = sampleMemory,
} = {}) {
  const reservationDir = canonicalDir(dir);
  dir = reservationDir;
  const read = () => readQueue(dir, { gateMarker });
  if (nativeReservations.has(reservationDir) || read().length) return null;
  nativeReservations.add(reservationDir);
  let ticket;
  let release;
  let granted = false;
  const cleanup = () => {
    try {
      release?.();
    } finally {
      nativeReservations.delete(reservationDir);
      if (ticket) fs.rmSync(ticket, { force: true });
      // The gate runs inside the long-lived daemon, whose pid never ends, so only this rewrite
      // takes it off the Build queue card.
      if (ticket) refreshQueueStatus(dir, { gateMarker });
    }
  };
  try {
    if (memoryDeferral(await memory()) || read().length) return null;
    const identity = processIdentity(process.pid, { forStatus: true });
    if (!identity) return null;
    ticket = enqueue(dir, { label: "Factory heavy gate", identity });
    dir = path.dirname(ticket);
    if (read()[0]?.file !== ticket) return null;
    release = acquireSlot(dir, { ticket });
    if (!release || read().some((entry) => entry.gate || (entry.startedAt && !entry.identity)))
      return null;
    writeTicket(ticket, { ...readJson(ticket), startedAt: Date.now(), nativeReservation: true });
    refreshQueueStatus(dir, { gateMarker });
    granted = true;
    const finish = () => {
      if (!granted) return;
      granted = false;
      try {
        if (binding) writeBinding({ ...binding, abandoned: true });
      } finally {
        cleanup();
      }
    };
    const file = nativeRunPath(dir);
    let binding;
    let guardDone;
    function writeBinding(record) {
      const temp = file + ".tmp";
      fs.writeFileSync(temp, JSON.stringify(record), { mode: 0o600, flush: true });
      fs.renameSync(temp, file);
      syncDirectory(dir);
    }
    finish.bind = (run) => {
      if (!granted || binding || nativeRunExists(dir)) return false;
      binding = { ...run, owner: identity, token: randomUUID(), boundAt: Date.now() };
      writeBinding(binding);
      refreshQueueStatus(dir, { gateMarker });
      // Old queue clients already honor foreground process-group ownership. The guard
      // retains that ownership after daemon death until the exact run is reconciled.
      const guard = spawn(
        process.execPath,
        [fileURLToPath(import.meta.url), "native-run-guard", dir, binding.token],
        { detached: true, stdio: "ignore" },
      );
      guardDone = new Promise((resolve) => {
        guard.once("exit", resolve);
        guard.once("error", resolve);
      });
      guard.unref();
      const id = guard.pid && processIdentity(guard.pid);
      if (!id) return false;
      binding.guard = { ...id, group: true };
      release.addChild(binding.guard);
      writeBinding(binding);
      return true;
    };
    finish.clear = async (container) => {
      if (!granted || binding?.container !== container) return;
      fs.unlinkSync(file);
      binding = undefined;
      syncDirectory(dir);
      refreshQueueStatus(dir, { gateMarker });
      await guardDone;
    };
    return finish;
  } finally {
    if (!granted) cleanup();
  }
}

/** Returns a reason to defer a heavy start, or null when memory allows it. */
export function memoryDeferral({ pressureLevel, freePercent, swapoutBytesPerSecond }) {
  if (pressureLevel >= CRITICAL_PRESSURE) return "macOS reports critical memory pressure";
  if (Number.isFinite(freePercent) && freePercent < MIN_FREE_PERCENT) {
    return `only ${freePercent}% of memory is free (need ${MIN_FREE_PERCENT}%)`;
  }
  if (swapoutBytesPerSecond > MAX_SWAPOUT_BYTES_PER_SECOND) {
    const mib = (swapoutBytesPerSecond / 1024 / 1024).toFixed(1);
    return `the system is swapping out ${mib} MiB/s`;
  }
  return null;
}

function swapoutBytes() {
  if (process.platform === "darwin") {
    const stats = execFileSync("vm_stat", { encoding: "utf8" });
    const pageSize = Number(/page size of (\d+)/.exec(stats)?.[1] ?? 16384);
    return Number(/Swapouts:\s+(\d+)/.exec(stats)?.[1] ?? 0) * pageSize;
  }
  if (process.platform === "linux") {
    const stats = fs.readFileSync("/proc/vmstat", "utf8");
    return Number(/^pswpout (\d+)/m.exec(stats)?.[1] ?? 0) * 4096;
  }
  return 0;
}

function sysctl(name) {
  return Number(execFileSync("sysctl", ["-n", name], { encoding: "utf8" }).trim());
}

/** Samples memory over `windowMs`; unsupported platforms never defer. */
export async function sampleMemory(windowMs = POLL_MS) {
  const before = swapoutBytes();
  await new Promise((resolve) => setTimeout(resolve, windowMs));
  const swapoutBytesPerSecond = ((swapoutBytes() - before) * 1000) / windowMs;
  if (process.platform === "darwin") {
    return {
      pressureLevel: sysctl("kern.memorystatus_vm_pressure_level"),
      freePercent: sysctl("kern.memorystatus_level"),
      swapoutBytesPerSecond,
    };
  }
  if (process.platform === "linux") {
    const info = fs.readFileSync("/proc/meminfo", "utf8");
    const kb = (key) => Number(new RegExp(`^${key}:\\s+(\\d+)`, "m").exec(info)?.[1]);
    const freePercent = Math.round((kb("MemAvailable") / kb("MemTotal")) * 100);
    return { pressureLevel: 1, freePercent, swapoutBytesPerSecond };
  }
  return { pressureLevel: 1, freePercent: NaN, swapoutBytesPerSecond: 0 };
}

/** The command line and environment a heavy job runs with. */
export function launchSpec(command, { platform = process.platform, env = process.env } = {}) {
  const niced = ["nice", "-n", "10", ...command];
  const argv = platform === "darwin" ? ["taskpolicy", "-b", ...niced] : niced;
  // Marks the job so a nested caller, such as a dependency install, does not queue behind itself.
  const capped = { ...env, VORTEO_HEAVY_JOB: "1" };
  for (const [key, value] of Object.entries(TEST_WORKER_CAPS)) capped[key] ??= value;
  return { argv, env: capped };
}

function describe(entry) {
  return `${entry.label} (pid ${entry.pid}${entry.cwd ? `, ${entry.cwd}` : ""})`;
}

/** The class a job waits or waited in and where that came from; empty for the gate. */
function describePriority(entry) {
  const current = entry.gate ? null : ticketPriority(entry.originTicket || entry.file);
  if (!current) return "";
  const declared = entry.priority;
  if (declared === undefined && entry.prioritySource === undefined && current === "normal") {
    return " [priority normal, legacy ticket]";
  }
  // Only what this script writes is reported as declared. Anything else, such
  // as a hand-written urgent ticket, is shown as the unverified claim it is.
  const moved = { low: ", aged from low", high: ", held from high by an older-format waiter" };
  const written =
    entry.prioritySource === "declared" &&
    DECLARABLE.has(declared) &&
    (current === declared || (current === "normal" && moved[declared]));
  if (!written) return ` [priority ${current}, unverified]`;
  return ` [priority ${current}${current === declared ? "" : moved[declared]}, declared]`;
}

function jobKey(entry) {
  if (entry.gate) return `gate:${entry.native ? "native" : path.basename(entry.file)}`;
  return `ticket:${path.basename(entry.originTicket || entry.file)}`;
}

/** A ticket and its compatibility guards describe one job in the flat queue directory. */
function liveJobs(entries) {
  const jobs = new Map();
  for (const entry of entries) {
    const key = jobKey(entry);
    const previous = jobs.get(key);
    if (!previous) {
      jobs.set(key, entry);
      continue;
    }
    // Prefer the live wrapper ticket; if it died, show its surviving child.
    const primary = !entry.slotGuard && !entry.gate;
    const survivingChild = previous.slotGuard && entry.identity?.group;
    const preferred = primary || survivingChild ? entry : previous;
    const fallback = preferred === entry ? previous : entry;
    jobs.set(key, {
      ...preferred,
      startedAt: preferred.startedAt || fallback.startedAt,
      agentId: preferred.agentId || fallback.agentId,
      deferredBy: preferred.deferredBy ?? fallback.deferredBy,
      processGroupId: preferred.processGroupId ?? fallback.processGroupId,
    });
  }
  return [...jobs.values()];
}

/**
 * The status file this queue keeps current for the Vorteo daemon: a "heavy-job status v1"
 * document (packages/protocol/src/heavy-jobs.ts). Not a .json name, so no copy of this script
 * mistakes it for a ticket.
 */
export const STATUS_FILE = "heavy-job-status.v1";

function linuxProcessNamespace() {
  if (process.platform !== "linux") return undefined;
  try {
    return fs.readlinkSync("/proc/self/ns/pid");
  } catch {
    // A reader without namespace evidence will omit these process-backed rows.
    return undefined;
  }
}

function buildsGateEvidence(entry) {
  if (!entry.gate || entry.native) return null;
  try {
    const stat = fs.lstatSync(entry.file);
    if (!stat.isFile()) return null;
    const value = entry.buildsGateStartedAt;
    let startedAt = NaN;
    if (typeof value === "string") startedAt = Date.parse(value);
    if (typeof value === "number") startedAt = value < 100_000_000_000 ? value * 1_000 : value;
    const start = statusProcessStart(entry.pid);
    const processTime = start ? Date.parse(`${start} UTC`) : NaN;
    const legacy = !Number.isFinite(startedAt) || !Number.isFinite(processTime);
    return {
      processStart: !legacy && processTime <= startedAt ? start : undefined,
      buildsGateStamp: [stat.dev, stat.ino, stat.mtimeMs, stat.ctimeMs].join(":"),
      buildsGateLegacy: legacy || undefined,
    };
  } catch {
    return null;
  }
}

function ticketProcessStart(identity) {
  if (!identity || identity.statusStart) return identity?.statusStart;
  // A newer writer may encounter a live ticket from before UTC starts were recorded.
  // Carry it forward only after rechecking the earlier boot and start fingerprint.
  const current = processIdentity(identity.pid, { forStatus: true });
  return current && current.boot === identity.boot && current.start === identity.start
    ? current.statusStart
    : undefined;
}

/** The queue in `entries` (from readQueue) as a heavy-job status v1 document. */
export function queueStatus(entries, now = Date.now()) {
  const groups = new Map();
  for (const entry of entries) {
    if (entry.identity?.group) groups.set(jobKey(entry), entry.identity);
  }
  const hasNativeMarker = entries.some((entry) => entry.native);
  const live = liveJobs(entries).filter((entry) => !hasNativeMarker || !entry.nativeReservation);
  const deferrals = new Map(live.map((entry) => [jobKey(entry), entry.deferredBy]));
  const ticketIds = new Set(
    live
      .filter((entry) => !entry.gate)
      .map((entry) => path.basename(entry.originTicket || entry.file)),
  );
  const projected = live.map((entry) => {
    const key = jobKey(entry);
    const group = groups.get(key);
    const gate = buildsGateEvidence(entry);
    const basename = path.basename(entry.originTicket || entry.file);
    const id = entry.gate && !entry.native && ticketIds.has(basename) ? key : basename;
    return {
      key,
      job: {
        id,
        label: entry.label,
        state: entry.startedAt || entry.gate ? "running" : "waiting",
        arrivedAt: entry.queuedAt ?? null,
        startedAt: entry.startedAt ?? null,
        pid: entry.native ? null : (entry.pid ?? null),
        processGroupId: group?.pid,
        processStart: gate?.processStart ?? ticketProcessStart(group ?? entry.identity),
        buildsGateStamp: gate?.buildsGateStamp,
        buildsGateLegacy: gate?.buildsGateLegacy,
        agentId: entry.agentId ?? null,
      },
    };
  });
  const running = projected.filter((item) => item.job.state === "running");
  const waiting = projected.filter((item) => item.job.state === "waiting");
  for (const [index, item] of waiting.entries()) {
    const deferral = deferrals.get(item.key);
    if (index > 0) item.job.wait = { reason: "slot", text: `Behind "${waiting[0].job.label}".` };
    else if (running.length > 0) {
      item.job.wait = {
        reason: "slot",
        text: `Waiting for "${running[0].job.label}" to finish.`,
      };
    } else if (deferral) {
      item.job.wait = { reason: "memory", text: deferral };
    } else item.job.wait = { reason: "starting", text: "First in line; starting." };
  }
  const processNamespace = linuxProcessNamespace();
  return {
    version: 1,
    kind: "slot",
    observedAt: now,
    processIdentityVersion: 1,
    processNamespace,
    jobs: [...running, ...waiting].map((item) => item.job),
  };
}

/** Rewrites the status file atomically. It is a courtesy to the interface: never fail a job for it. */
export function writeQueueStatus(dir, entries, now = Date.now()) {
  const file = path.join(dir, STATUS_FILE);
  const temp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  try {
    const { dev, ino } = fs.statSync(dir, { bigint: true });
    const queueId = createHash("sha256").update(`${bootId()}:${dev}:${ino}`).digest("hex");
    const snapshot = { ...queueStatus(entries, now), queueId };
    fs.writeFileSync(temp, JSON.stringify(snapshot), { mode: 0o600, flag: "wx" });
    fs.renameSync(temp, file);
  } catch {
    try {
      fs.rmSync(temp, { force: true });
    } catch {
      // A temporary file left behind is not a ticket and nothing reads it.
    }
  }
}

function refreshQueueStatus(dir, options) {
  try {
    writeQueueStatus(dir, readQueue(dir, options));
  } catch {
    // The next waiter's poll rewrites it.
  }
}

/**
 * Records on a waiter's own ticket why the memory guard holds its start back, or clears it with
 * null, so the status file can say so. Only the waiter's process writes its ticket. A courtesy
 * like the status file: a failed write never fails the job.
 */
export function noteDeferral(file, reason) {
  try {
    const ticket = readJson(file);
    if (!ticket) return;
    if (reason) ticket.deferredBy = reason;
    else delete ticket.deferredBy;
    writeTicket(file, ticket);
  } catch {
    // The card shows no reason until a later note succeeds.
  }
}

/** Waits for the slot. `waiter.file` follows the ticket through its promotions. */
async function waitForSlot(dir, waiter, log) {
  let last = "";
  const say = (message) => {
    if (message !== last) log(message);
    last = message;
  };
  let deferred = null;
  for (;;) {
    const queue = readQueue(dir);
    // Rename and bookkeeping share one synchronous step, so a signal handler
    // always removes the ticket's current name. A move restarts the pass:
    // every claim follows a queue read taken after the ticket's last rename.
    const placed = placeTicket(waiter.file, { declared: waiter.priority, queue });
    if (placed !== waiter.file) {
      waiter.file = placed;
      if (waiter.priority === "low") log("Waited long enough to move up to normal priority.");
      else if (ticketPriority(placed) === "high") log("Queued at high priority again.");
      else log("An older-format waiter arrived first; waiting behind it in arrival order.");
      continue;
    }
    writeQueueStatus(dir, queue);
    const ticket = waiter.file;
    const position = queue.findIndex((entry) => entry.file === ticket);
    if (position === -1) throw new Error("heavy-job ticket disappeared from the queue");
    if (position > 0) {
      say(`Queued at position ${position + 1}; waiting for ${describe(queue[0])}.`);
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
      continue;
    }
    const reason = memoryDeferral(await sampleMemory());
    if (reason !== deferred) {
      // Status only: the Build queue card shows why the first job waits. Admission is unchanged.
      deferred = reason;
      noteDeferral(waiter.file, reason);
      refreshQueueStatus(dir);
    }
    // The memory sample takes a poll interval. A waiter that arrived or moved
    // ahead meanwhile goes first; one that lands after this check loses the
    // atomic claim below or waits for this job, like any arrival after a start.
    if (!reason && readQueue(dir)[0]?.file !== ticket) continue;
    if (!reason) {
      const release = acquireSlot(dir, { ticket });
      if (release) {
        // Legacy callers honor the earliest guard and we drain marked holders.
        // An old caller paused AFTER its last check can still launch: new code
        // cannot revoke that decision. This rollout window ends as old copies
        // pick up main and their finite jobs finish; fresh CI is single-version.
        while (readQueue(dir).some((entry) => entry.startedAt && !entry.identity && !entry.gate)) {
          say("Waiting for the running legacy heavy job to finish.");
          await new Promise((resolve) => setTimeout(resolve, POLL_MS));
        }
        return release;
      }
      say("Waiting for the running heavy job to release the slot.");
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
      continue;
    }
    say(`Holding the heavy slot but deferring the start: ${reason}.`);
  }
}

async function runQueuedCommand(args) {
  const separator = args.indexOf("--");
  const command = separator === -1 ? [] : args.slice(separator + 1);
  const labelIndex = args.indexOf("--label");
  const label = labelIndex !== -1 && labelIndex < separator ? args[labelIndex + 1] : command[0];
  if (command.length === 0) {
    console.error(
      "usage: heavy-job.mjs run [--label <text>] [--priority low|normal|high] -- <command> [args...] (foreground commands only; daemonizing or changing session/group is unsupported)",
    );
    return 2;
  }
  let priority;
  try {
    priority = declaredPriority(priorityArgument(args.slice(0, separator)));
  } catch (error) {
    console.error(`heavy-job.mjs: ${error.message}`);
    return 2;
  }
  const waiter = {
    file: enqueue(defaultQueueDir(), {
      label,
      priority,
      identity: processIdentity(process.pid, { forStatus: true }),
    }),
    priority,
  };
  const dir = path.dirname(waiter.file);
  let releaseSlot;
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    releaseSlot?.();
    fs.rmSync(waiter.file, { force: true });
    refreshQueueStatus(dir);
  };
  process.on("exit", release);
  const log = (message) => console.error(`[heavy-job] ${message}`);
  const stop = (signal) => {
    release();
    process.exit(signal === "SIGINT" ? 130 : 143);
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);

  releaseSlot = await waitForSlot(dir, waiter, log);
  const ticket = waiter.file;
  writeTicket(ticket, { ...readJson(ticket), startedAt: Date.now() });
  log(`Starting ${label} with background priority.`);

  const spec = launchSpec(command);
  // The job cannot execute until its identity and legacy guard are durable.
  // If the wrapper dies before granting permission, EOF makes the shell exit.
  const child = spawn(
    "sh",
    ["-c", 'read -r token <&3 || exit 125; exec 3<&-; exec "$@"', "heavy-job", ...spec.argv],
    {
      stdio: ["inherit", "inherit", "inherit", "pipe"],
      detached: true,
      env: spec.env,
    },
  );
  const done = new Promise((resolve) => {
    child.on("error", (error) => {
      log(error.message);
      resolve(127);
    });
    child.on("exit", (code, signal) =>
      resolve(code ?? (signal ? 128 + os.constants.signals[signal] : 1)),
    );
  });
  const job = child.pid
    ? { ...processIdentity(child.pid, { forStatus: true }), group: true }
    : null;
  if (job?.pid) {
    releaseSlot.addChild(job);
    child.stdio[3].end("go\n");
  } else {
    child.stdio[3]?.destroy();
  }
  // After the job is on its way, so reading the queue does not delay its start.
  refreshQueueStatus(dir);
  process.removeListener("SIGINT", stop);
  process.removeListener("SIGTERM", stop);
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    process.on(signal, () => {
      try {
        process.kill(-child.pid, signal);
      } catch (error) {
        if (error.code !== "ESRCH") throw error;
      }
    });
  }
  const code = await done;
  if (job) {
    while (identityAlive(job)) await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  return code;
}

function status(args = []) {
  const entries = readQueue(defaultQueueDir());
  if (args.includes("--json")) {
    console.log(JSON.stringify(queueStatus(entries), null, 2));
    return 0;
  }
  const queue = liveJobs(entries);
  if (queue.length === 0) {
    console.log("The heavy slot is free.");
    return 0;
  }
  queue.forEach((entry, index) => {
    let state = "queued";
    if (entry.startedAt || entry.gate) state = "running";
    else if (index === 0) state = "starting";
    console.log(`${index + 1}. ${state}: ${describe(entry)}${describePriority(entry)}`);
    if (entry.native) nativeRunStatus(entry.native);
  });
  return 0;
}

if (isMainModule(import.meta.url)) {
  const [subcommand, ...rest] = process.argv.slice(2);
  if (subcommand === "run") process.exit(await runQueuedCommand(rest));
  if (subcommand === "status") process.exit(status(rest));
  if (subcommand === "recover") {
    try {
      process.exit(await recoverCommand(rest));
    } catch (error) {
      console.error(`heavy-job.mjs: ${error.message}`);
      process.exit(2);
    }
  }
  if (subcommand === "native-run-guard") {
    await keepNativeRun(...rest);
    process.exit(0);
  }
  console.error(
    "usage: heavy-job.mjs run|status|recover (foreground commands only; slot ends with the original process group)",
  );
  process.exit(2);
}

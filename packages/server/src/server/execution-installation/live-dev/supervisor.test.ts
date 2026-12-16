import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type RequestListener, type Server, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import { LiveDevSupervisor, type LiveDevServerStatus } from "./supervisor.js";

// The launcher stand-in uses POSIX process groups on Linux and macOS Hosts.
const posixTest = test.skipIf(process.platform === "win32");
const readiness = { timeoutMs: 180_000, pollMs: 20, recheckMs: 20, lateMs: 400 };
const runningStatus = "packager-status:running";

let root: string | undefined;
let supervisor: LiveDevSupervisor | undefined;
let responder: Server | undefined;

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  if (responder?.listening) {
    const server = responder;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  responder = undefined;
  await supervisor?.reconcile(false);
  supervisor = undefined;
  if (root) await rm(root, { recursive: true, force: true });
  root = undefined;
});

async function startSupervisor(respond: RequestListener, { pauseRechecks = false } = {}) {
  root = await mkdtemp(path.join(tmpdir(), "live-dev-supervisor-"));
  const checkout = path.join(root, "live", "source");
  await mkdir(path.join(checkout, "scripts"), { recursive: true });
  await writeFile(
    path.join(checkout, "scripts", "live-dev-server.mjs"),
    "setInterval(() => {}, 1000);\n",
  );

  const startedAt = Date.now();
  let now = startedAt;
  if (pauseRechecks) vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.spyOn(Date, "now").mockImplementation(() => now);
  const running = new LiveDevSupervisor({
    paths: {
      root: path.join(root, "live"),
      checkout,
      restartRequest: path.join(root, "live", "restart-request"),
      pidFile: path.join(root, "state", "live-dev", "metro.pid"),
      logFile: path.join(root, "state", "live-dev", "metro.log"),
    },
    origin: "https://box.example.ts.net",
    logger: createTestLogger(),
    readiness,
  });
  supervisor = running;
  await running.reconcile(true);
  const { port } = running.current();
  if (port === null) throw new Error("The test launcher did not start");

  const server = createServer(respond);
  responder = server;
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  const deadline = startedAt + readiness.timeoutMs;
  const cutoff = deadline + readiness.lateMs;
  now = deadline;
  // Advance one millisecond at a time so the test can stop at the failed state
  // before the first background recheck timer fires.
  const interval = pauseRechecks ? 1 : 50;
  await expect.poll(() => running.current().state, { timeout: 3_000, interval }).toBe("failed");
  return {
    running,
    expire: () => {
      now = cutoff;
    },
  };
}

function truncateReply(response: ServerResponse): void {
  response.write("packager-status:", () => {
    setTimeout(() => response.destroy(), 20);
  });
}

posixTest("a slow server recovers even when its first readiness reply is truncated", async () => {
  let truncated = false;
  const { running } = await startSupervisor((_req, res) => {
    if (supervisor?.current().state !== "failed") {
      res.end();
      return;
    }
    if (!truncated) {
      truncated = true;
      truncateReply(res);
      return;
    }
    res.end(runningStatus);
  });

  await expect.poll(() => running.current().state, { timeout: 3_000 }).toBe("ready");
  expect(truncated).toBe(true);
});

posixTest("the supervisor stops starting probes at the recheck cutoff", async () => {
  const { running, expire } = await startSupervisor((_req, res) => res.end(), {
    pauseRechecks: true,
  });
  const retrying = running.current();
  expire();
  vi.advanceTimersByTime(readiness.recheckMs);
  await Promise.resolve();

  // Reaching the terminal failed state synchronously at the wake means no probe was started.
  expect(running.current()).not.toEqual(retrying);
  expect(running.current().state).toBe("failed");
});

posixTest(
  "a readiness reply that crosses the recheck cutoff leaves the server failed",
  async () => {
    let expireDuringProbe: (() => void) | undefined;
    let retrying: LiveDevServerStatus | undefined;
    const { running, expire } = await startSupervisor((_req, res) => {
      if (expireDuringProbe) {
        retrying = supervisor?.current();
        expireDuringProbe();
        res.end(runningStatus);
        return;
      }
      res.end();
    });
    expireDuringProbe = expire;

    await expect.poll(() => retrying).toBeDefined();
    await expect.poll(() => running.current()).not.toEqual(retrying);
    expect(running.current().state).toBe("failed");
  },
);

posixTest(
  "a late launcher exit still restarts the live checkout after the stop deadline",
  async () => {
    const { running } = await startSupervisor((_req, res) => res.end());
    await running.checkRestartRequest();
    await writeFile(path.join(root!, "live", "restart-request"), "refresh");
    // Delay only the fixture launcher's signals, so the real exit arrives after
    // the supervisor has reported its timeout.
    const send = process.kill.bind(process);
    const group = -Number(
      await readFile(path.join(root!, "state", "live-dev", "metro.pid"), "utf8"),
    );
    expect(group).toBeLessThan(-1);
    const signals = vi.spyOn(process, "kill").mockImplementation((pid, signal) => {
      if (pid === group && (signal === "SIGTERM" || signal === "SIGKILL")) {
        return true;
      }
      return send(pid, signal);
    });
    let time = Date.now();
    vi.mocked(Date.now).mockImplementation(() => (time += 10000));
    await running.checkRestartRequest();
    expect(running.current().state).toBe("failed");
    signals.mockRestore();
    send(group, "SIGTERM");
    await expect.poll(() => running.current().port, { timeout: 6000 }).not.toBeNull();
  },
  10000,
);

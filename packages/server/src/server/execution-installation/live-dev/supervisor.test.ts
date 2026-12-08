import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import { LiveDevSupervisor } from "./supervisor.js";

// Live dev mode runs on macOS and Linux Hosts; the launcher stand-in uses POSIX process groups.
const posixTest = test.skipIf(process.platform === "win32");

let root: string | undefined;
let supervisor: LiveDevSupervisor | undefined;

afterEach(async () => {
  await supervisor?.reconcile(false);
  supervisor = undefined;
  if (root) await rm(root, { recursive: true, force: true });
  root = undefined;
});

/** A live checkout whose launcher starts answering as a running packager after `delayMs`. */
async function checkoutAnsweringAfter(delayMs: number) {
  root = await mkdtemp(path.join(tmpdir(), "live-dev-supervisor-"));
  const checkout = path.join(root, "live", "source");
  await mkdir(path.join(checkout, "scripts"), { recursive: true });
  await writeFile(
    path.join(checkout, "scripts", "live-dev-server.mjs"),
    `import { createServer } from "node:http";
const port = Number(process.env.PASEO_LIVE_DEV_PORT);
setTimeout(() => {
  createServer((req, res) => res.end(req.url === "/status" ? "packager-status:running" : ""))
    .listen(port, "127.0.0.1");
}, ${delayMs});
setInterval(() => {}, 1000);
`,
  );
  return {
    root: path.join(root, "live"),
    checkout,
    restartRequest: path.join(root, "live", "restart-request"),
    pidFile: path.join(root, "state", "live-dev", "metro.pid"),
    logFile: path.join(root, "state", "live-dev", "metro.log"),
  };
}

// A server that is slow to bundle, as on a busy Host, answered after the readiness deadline
// while still running. It stayed "failed" with nothing checking again, so System Health kept
// counting a server that was serving.
posixTest(
  "a live dev server that answers after the readiness deadline becomes ready",
  async () => {
    const paths = await checkoutAnsweringAfter(1_500);
    supervisor = new LiveDevSupervisor({
      paths,
      origin: "https://box.example.ts.net",
      logger: createTestLogger(),
      readiness: { timeoutMs: 300, pollMs: 50, recheckMs: 100, lateMs: 10_000 },
    });
    await supervisor.reconcile(true);
    await vi.waitFor(() => expect(supervisor!.current().state).toBe("failed"), {
      timeout: 1_200,
    });
    await vi.waitFor(() => expect(supervisor!.current().state).toBe("ready"), {
      timeout: 5_000,
      interval: 50,
    });
  },
  15_000,
);

// The late checks are bounded: if the launcher's own server never answers, something else that
// later answers on that port must not receive the owner's proxied traffic.
posixTest(
  "a live dev server is checked again only for a bounded time after the deadline",
  async () => {
    const paths = await checkoutAnsweringAfter(1_500);
    supervisor = new LiveDevSupervisor({
      paths,
      origin: "https://box.example.ts.net",
      logger: createTestLogger(),
      readiness: { timeoutMs: 200, pollMs: 50, recheckMs: 50, lateMs: 400 },
    });
    await supervisor.reconcile(true);
    await vi.waitFor(() => expect(supervisor!.current().state).toBe("failed"), {
      timeout: 1_200,
    });
    await new Promise((resolve) => setTimeout(resolve, 2_500));
    expect(supervisor.current().state).toBe("failed");
  },
  15_000,
);

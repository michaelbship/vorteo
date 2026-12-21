import { createHash } from "node:crypto";
import { request as httpRequest } from "node:http";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import pino from "pino";
import { expect, test } from "vitest";
import { hashDaemonPassword } from "../auth.js";
import type { InstallationConfig } from "./config.js";
import { computeBootAttention, createInstallationServer } from "./server.js";

const INSTALLATION_ID = "00000000-0000-4000-8000-000000000002";

function digest(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function sendHttp(
  url: string,
  options: {
    method: "GET" | "POST";
    headers: Record<string, string>;
    body?: string;
  },
): Promise<{
  status: number;
  headers: Record<string, string | string[] | undefined>;
  text: string;
}> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(url, { method: options.method, headers: options.headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => {
        resolve({
          status: res.statusCode ?? 0,
          headers: res.headers,
          text: Buffer.concat(chunks).toString("utf8"),
        });
      });
    });
    req.on("error", reject);
    if (options.body) req.write(options.body);
    req.end();
  });
}

test("POST /api/installation/owner/bootstrap enforces origin, auth, no-store, and returns single-hop connections", async () => {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), "vorteo-owner-bootstrap-")));
  const passwordFile = path.join(dir, "owner-password");
  await writeFile(passwordFile, "owner-secret\n", "utf8");

  const config: InstallationConfig = {
    public: {
      version: 1,
      installationId: INSTALLATION_ID,
      origin: "https://owner.example.test",
      environments: [
        { kind: "host", serverId: "host", endpoint: "host.example.test", useTls: true },
        { kind: "container", serverId: "dev", endpoint: "dev.example.test", useTls: true },
      ],
    },
    listenPort: 6770,
    webDistDir: dir,
    stateDir: dir,
    ownerPasswordFile: passwordFile,
    ownerPasswordHash: hashDaemonPassword("owner-secret"),
    hostAgentTokenHash: digest("host-agent-token"),
    containerAgentTokenHash: digest("guest-agent-token"),
    host: { endpoint: "127.0.0.1:6771", password: "host-daemon-password" },
    container: { endpoint: "127.0.0.1:6768", password: "dev-daemon-password" },
  };

  const app = createInstallationServer(
    config,
    {
      restart: async () => {
        throw new Error("Unexpected daemon restart");
      },
    },
    pino({ level: "silent" }),
  );
  const listener = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => listener.once("listening", resolve));
  const address = listener.address();
  if (!address || typeof address === "string") throw new Error("Missing server address");
  config.listenPort = address.port;
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    // 1. Cross-origin request is rejected with 403 and Cache-Control: no-store.
    const crossOrigin = await sendHttp(`${baseUrl}/api/installation/owner/bootstrap`, {
      method: "POST",
      headers: {
        Host: "owner.example.test",
        Origin: "https://evil.example.test",
        "Content-Type": "application/json",
      },
      body: "{}",
    });
    expect(crossOrigin.status).toBe(403);
    expect(crossOrigin.headers["cache-control"]).toContain("no-store");

    // 1b. A request for a host the coordinator does not serve is refused before any owner
    // check, and that refusal is not cached either.
    const unknownHost = await sendHttp(`${baseUrl}/api/installation/owner/bootstrap`, {
      method: "POST",
      headers: {
        Host: "elsewhere.example.test",
        Origin: "https://elsewhere.example.test",
        "Content-Type": "application/json",
      },
      body: "{}",
    });
    expect(unknownHost.status).toBe(403);
    expect(unknownHost.headers["cache-control"]).toContain("no-store");
    expect(unknownHost.text).not.toContain("host-daemon-password");

    // 2. Unauthenticated same-origin request is rejected with 401 and Cache-Control: no-store.
    const unauthenticated = await sendHttp(`${baseUrl}/api/installation/owner/bootstrap`, {
      method: "POST",
      headers: {
        Host: "owner.example.test",
        Origin: "https://owner.example.test",
        "Content-Type": "application/json",
      },
      body: "{}",
    });
    expect(unauthenticated.status).toBe(401);
    expect(unauthenticated.headers["cache-control"]).toContain("no-store");
    expect(unauthenticated.text).not.toContain("host-daemon-password");

    // 2b. The lightweight boot status sits behind the same owner gate.
    const unauthenticatedBootStatus = await sendHttp(
      `${baseUrl}/api/installation/owner/boot-status/query`,
      {
        method: "POST",
        headers: {
          Host: "owner.example.test",
          Origin: "https://owner.example.test",
          "Content-Type": "application/json",
        },
        body: "{}",
      },
    );
    expect(unauthenticatedBootStatus.status).toBe(401);
    expect(unauthenticatedBootStatus.headers["cache-control"]).toContain("no-store");

    // 3. Agent bearer token is never accepted on owner bootstrap.
    const agentAttempt = await sendHttp(`${baseUrl}/api/installation/owner/bootstrap`, {
      method: "POST",
      headers: {
        Host: "owner.example.test",
        Origin: "https://owner.example.test",
        Authorization: "Bearer host-agent-token",
        "Content-Type": "application/json",
      },
      body: "{}",
    });
    expect(agentAttempt.status).toBe(401);

    // 3b. Valid owner bearer password WITHOUT a live owner session cookie is rejected with 401
    // so bootstrap matches /api/installation/owner/session semantics.
    const bearerWithoutCookie = await sendHttp(`${baseUrl}/api/installation/owner/bootstrap`, {
      method: "POST",
      headers: {
        Host: "owner.example.test",
        Origin: "https://owner.example.test",
        Authorization: "Bearer owner-secret",
        "Content-Type": "application/json",
      },
      body: "{}",
    });
    expect(bearerWithoutCookie.status).toBe(401);
    expect(bearerWithoutCookie.headers["cache-control"]).toContain("no-store");
    expect(bearerWithoutCookie.text).not.toContain("host-daemon-password");

    // 4. Unlock creates an owner session cookie; subsequent bootstrap succeeds in a single POST.
    const unlock = await sendHttp(`${baseUrl}/api/installation/owner/unlock`, {
      method: "POST",
      headers: {
        Host: "owner.example.test",
        Origin: "https://owner.example.test",
        Authorization: "Bearer owner-secret",
        "Content-Type": "application/json",
      },
      body: "{}",
    });
    expect(unlock.status).toBe(200);
    const setCookie = unlock.headers["set-cookie"];
    const cookieHeader = (Array.isArray(setCookie) ? setCookie[0] : setCookie)?.split(";")[0];
    expect(cookieHeader).toMatch(/^[\w-]*vorteo-owner[\w-]*=.+/);

    const bootstrap = await sendHttp(`${baseUrl}/api/installation/owner/bootstrap`, {
      method: "POST",
      headers: {
        Host: "owner.example.test",
        Origin: "https://owner.example.test",
        Cookie: cookieHeader!,
        "Content-Type": "application/json",
      },
      body: "{}",
    });
    expect(bootstrap.status).toBe(200);
    expect(bootstrap.headers["cache-control"]).toContain("no-store");
    const body = JSON.parse(bootstrap.text);
    expect(body).toEqual({
      sessions: true,
      passwordFile,
      authenticated: true,
      expiresAt: expect.any(String),
      installationId: INSTALLATION_ID,
      connections: [
        {
          kind: "host",
          serverId: "host",
          endpoint: "host.example.test",
          useTls: true,
          password: "host-daemon-password",
        },
        {
          kind: "container",
          serverId: "dev",
          endpoint: "dev.example.test",
          useTls: true,
          password: "dev-daemon-password",
        },
      ],
    });

    // 4b. A session belongs to the origin that created it: the public session's token,
    // replayed from the loopback origin under the local cookie name, does not unlock it.
    const replayedLocally = await sendHttp(`${baseUrl}/api/installation/owner/bootstrap`, {
      method: "POST",
      headers: {
        Host: `127.0.0.1:${address.port}`,
        Origin: `http://127.0.0.1:${address.port}`,
        Cookie: `vorteo-owner-local-${address.port}=${cookieHeader!.split("=").slice(1).join("=")}`,
        "Content-Type": "application/json",
      },
      body: "{}",
    });
    expect(replayedLocally.status).toBe(401);
    expect(replayedLocally.text).not.toContain("host-daemon-password");

    // 4c. Only POST is served; another method never returns connections.
    const getBootstrap = await sendHttp(`${baseUrl}/api/installation/owner/bootstrap`, {
      method: "GET",
      headers: {
        Host: "owner.example.test",
        Origin: "https://owner.example.test",
        Cookie: cookieHeader!,
      },
    });
    expect(getBootstrap.status).toBe(404);
    expect(getBootstrap.headers["cache-control"]).toContain("no-store");
    expect(getBootstrap.text).not.toContain("host-daemon-password");

    // 5. Lightweight owner boot-status/query returns quiet attention + liveDev status.
    const quietBootStatus = await sendHttp(`${baseUrl}/api/installation/owner/boot-status/query`, {
      method: "POST",
      headers: {
        Host: "owner.example.test",
        Origin: "https://owner.example.test",
        Cookie: cookieHeader!,
        "Content-Type": "application/json",
      },
      body: "{}",
    });
    expect(quietBootStatus.status).toBe(200);
    expect(quietBootStatus.headers["cache-control"]).toContain("no-store");
    expect(JSON.parse(quietBootStatus.text)).toMatchObject({
      hasAttention: false,
      liveDev: expect.objectContaining({ mode: "reliable" }),
    });

    // 6. A failed restart (with 0 active restarts) flips boot-status/query hasAttention to true.
    const restartReq = await sendHttp(`${baseUrl}/api/installation/owner/restarts`, {
      method: "POST",
      headers: {
        Host: "owner.example.test",
        Origin: "https://owner.example.test",
        Cookie: cookieHeader!,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ target: "host", reason: "Trigger failure check" }),
    });
    expect(restartReq.status).toBe(201);
    const createdJob = JSON.parse(restartReq.text) as { id: string; revision: string };
    const approveReq = await sendHttp(
      `${baseUrl}/api/installation/owner/restarts/${createdJob.id}/decision`,
      {
        method: "POST",
        headers: {
          Host: "owner.example.test",
          Origin: "https://owner.example.test",
          Cookie: cookieHeader!,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ decision: "approve", revision: createdJob.revision }),
      },
    );
    expect(approveReq.status).toBe(200);
    await app.drainRestarts();
    const summaryAfterFailure = await sendHttp(`${baseUrl}/api/installation/restart-summary`, {
      method: "GET",
      headers: { Host: "owner.example.test" },
    });
    expect(JSON.parse(summaryAfterFailure.text)).toMatchObject({
      requested: 0,
      queued: 0,
      running: 0,
    });
    const failedBootStatus = await sendHttp(`${baseUrl}/api/installation/owner/boot-status/query`, {
      method: "POST",
      headers: {
        Host: "owner.example.test",
        Origin: "https://owner.example.test",
        Cookie: cookieHeader!,
        "Content-Type": "application/json",
      },
      body: "{}",
    });
    expect(failedBootStatus.status).toBe(200);
    expect(JSON.parse(failedBootStatus.text)).toMatchObject({
      hasAttention: true,
    });

    // 7. Revoking the session cookie via /lock rejects bootstrap even when owner bearer is sent.
    const lock = await sendHttp(`${baseUrl}/api/installation/owner/lock`, {
      method: "POST",
      headers: {
        Host: "owner.example.test",
        Origin: "https://owner.example.test",
        Cookie: cookieHeader!,
        "Content-Type": "application/json",
      },
      body: "{}",
    });
    expect(lock.status).toBe(200);
    const revokedWithBearer = await sendHttp(`${baseUrl}/api/installation/owner/bootstrap`, {
      method: "POST",
      headers: {
        Host: "owner.example.test",
        Origin: "https://owner.example.test",
        Cookie: cookieHeader!,
        Authorization: "Bearer owner-secret",
        "Content-Type": "application/json",
      },
      body: "{}",
    });
    expect(revokedWithBearer.status).toBe(401);
    expect(revokedWithBearer.headers["cache-control"]).toContain("no-store");
    expect(revokedWithBearer.text).not.toContain("host-daemon-password");
  } finally {
    await new Promise<void>((resolve) => listener.close(() => resolve()));
    await rm(dir, { recursive: true, force: true });
  }
});

test("POST /api/installation/owner/boot-status/query forwards synchronous journal failures to Express without unhandledRejection", async () => {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), "vorteo-boot-status-err-")));
  const passwordFile = path.join(dir, "owner-password");
  await writeFile(passwordFile, "owner-secret\n", "utf8");

  const config: InstallationConfig = {
    public: {
      version: 1,
      installationId: INSTALLATION_ID,
      origin: "https://owner.example.test",
      environments: [
        { kind: "host", serverId: "host", endpoint: "host.example.test", useTls: true },
      ],
    },
    listenPort: 6770,
    webDistDir: dir,
    stateDir: dir,
    ownerPasswordFile: passwordFile,
    ownerPasswordHash: hashDaemonPassword("owner-secret"),
    hostAgentTokenHash: digest("host-agent-token"),
    containerAgentTokenHash: digest("guest-agent-token"),
    host: { endpoint: "127.0.0.1:6771", password: "host-daemon-password" },
  };

  const app = createInstallationServer(
    config,
    {
      restart: async () => {
        throw new Error("Unexpected daemon restart");
      },
    },
    pino({ level: "silent" }),
  );
  const listener = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => listener.once("listening", resolve));
  const address = listener.address();
  if (!address || typeof address === "string") throw new Error("Missing server address");
  config.listenPort = address.port;
  const baseUrl = `http://127.0.0.1:${address.port}`;

  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => {
    unhandled.push(reason);
  };
  process.on("unhandledRejection", onUnhandled);
  try {
    const unlock = await sendHttp(`${baseUrl}/api/installation/owner/unlock`, {
      method: "POST",
      headers: {
        Host: "owner.example.test",
        Origin: "https://owner.example.test",
        Authorization: "Bearer owner-secret",
        "Content-Type": "application/json",
      },
      body: "{}",
    });
    expect(unlock.status).toBe(200);
    const setCookie = unlock.headers["set-cookie"];
    const cookieHeader = (Array.isArray(setCookie) ? setCookie[0] : setCookie)?.split(";")[0];
    expect(cookieHeader).toMatch(/^[\w-]*vorteo-owner[\w-]*=.+/);

    // Corrupt the lifecycle journal so restarts.listServices() throws synchronously inside the handler.
    await writeFile(path.join(dir, "restart-jobs.json"), "{corrupt-journal", "utf8");

    const response = await sendHttp(`${baseUrl}/api/installation/owner/boot-status/query`, {
      method: "POST",
      headers: {
        Host: "owner.example.test",
        Origin: "https://owner.example.test",
        Cookie: cookieHeader!,
        "Content-Type": "application/json",
      },
      body: "{}",
    });
    expect(response.status).toBe(500);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(unhandled).toEqual([]);
  } finally {
    process.off("unhandledRejection", onUnhandled);
    await new Promise<void>((resolve) => listener.close(() => resolve()));
    await rm(dir, { recursive: true, force: true });
  }
});

test("computeBootAttention excludes failed session-host-install records already resolved by live status", () => {
  const base = {
    dismissals: [],
    restarts: [],
    helpers: [],
    brokers: [],
    monitors: [],
    services: [],
    instructionRequests: { revision: 1, requests: [] },
  };
  const failedInstall = {
    id: "sh-install-1",
    status: "failed",
    target: "session-host",
    operation: "session-host-install",
    createdAt: "2026-12-15T10:00:00.000Z",
  };
  const healthyLiveStatus = {
    supported: true,
    installed: true,
    detail: {
      label: "local.vorteo.test.session-host",
      observedAt: "2026-12-15T10:05:00.000Z",
      plist: "matching" as const,
      loaded: true,
      pid: 4242,
      lastExitStatus: 0,
      runs: 1,
      settingEnabled: false,
      host: { pid: 4242, sessions: 0 },
    },
  };

  // Without live proof, the failed install needs attention.
  expect(
    computeBootAttention({
      ...base,
      sessionHosts: [failedInstall],
      sessionHostStatus: null,
    }),
  ).toBe(true);

  // With matching live status answering after job creation, the failed install is resolved.
  expect(
    computeBootAttention({
      ...base,
      sessionHosts: [failedInstall],
      sessionHostStatus: healthyLiveStatus,
    }),
  ).toBe(false);

  // A failed session-host-restart is NOT resolved merely because the service is answering.
  expect(
    computeBootAttention({
      ...base,
      sessionHosts: [{ ...failedInstall, id: "sh-restart-1", operation: "session-host-restart" }],
      sessionHostStatus: healthyLiveStatus,
    }),
  ).toBe(true);
});

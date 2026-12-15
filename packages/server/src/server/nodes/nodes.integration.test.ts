import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { SessionOutboundMessage } from "@getpaseo/protocol/messages";
import { ExecutionNodeRegistry } from "./registry.js";
import { ExecutionNodeSession } from "./session.js";

function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (!addr || typeof addr === "string") {
        srv.close();
        reject(new Error("failed to pick free port"));
        return;
      }
      const { port } = addr;
      srv.close(() => resolve(port));
    });
    srv.on("error", reject);
  });
}

async function waitForPort(host: string, port: number, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ok = await new Promise<boolean>((resolve) => {
      const socket = net.connect({ host, port }, () => {
        socket.destroy();
        resolve(true);
      });
      socket.on("error", () => resolve(false));
    });
    if (ok) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`Timed out waiting for ${host}:${port} to accept connections`);
}

describe("ExecutionNodeRegistry <-> live Go vorteo-node integration", () => {
  let tmpDir: string;
  let binaryPath: string;
  let scopedProc: ChildProcess | null = null;
  let fullProc: ChildProcess | null = null;
  let registry: ExecutionNodeRegistry;
  let scopedWorkDir: string;
  let fullWorkDir: string;
  let scopedNodeId: string;
  let fullNodeId: string;

  beforeAll(async () => {
    tmpDir = mkdtempSync(path.join(os.tmpdir(), "vorteo-node-e2e-"));
    const paseoHome = path.join(tmpDir, "host-home");
    const scopedState = path.join(tmpDir, "scoped-state");
    const fullState = path.join(tmpDir, "full-state");
    scopedWorkDir = path.join(tmpDir, "scoped-work");
    fullWorkDir = path.join(tmpDir, "full-work");
    mkdirSync(paseoHome, { recursive: true, mode: 0o700 });
    mkdirSync(scopedWorkDir, { recursive: true, mode: 0o700 });
    mkdirSync(fullWorkDir, { recursive: true, mode: 0o700 });

    // Compile the real Go vorteo-node binary directly from the repo!
    binaryPath = path.join(tmpDir, "vorteo-node");
    const goDir = path.resolve(import.meta.dirname, "../../../../../tools/vorteo-node");
    execFileSync("go", ["build", "-o", binaryPath, "./cmd/vorteo-node"], {
      cwd: goDir,
      stdio: "pipe",
    });

    registry = new ExecutionNodeRegistry(paseoHome, {
      serverId: "srv_m5lab_test",
      label: "M5 Lab Test Host",
    });

    // 1. Scoped-user node (kernel-rooted fs/transfer only; remote exec disabled)
    const scopedPort = await findFreePort();
    execFileSync(
      binaryPath,
      [
        "init",
        "--state",
        scopedState,
        "--name",
        "Scoped-E2E",
        "--profile",
        "scoped-user",
        "--listen",
        `127.0.0.1:${scopedPort}`,
        "--roots",
        scopedWorkDir,
      ],
      { stdio: "pipe" },
    );
    const scopedOffer = await registry.createPairingOffer({ direction: "inbound" });
    const scopedLinkJson = execFileSync(
      binaryPath,
      [
        "link",
        scopedOffer.token,
        "--state",
        scopedState,
        "--tenant",
        "aubrey",
        "--roots",
        scopedWorkDir,
      ],
      { encoding: "utf8" },
    );
    const scopedLinked = JSON.parse(scopedLinkJson) as {
      nodeId: string;
      nodeCertPem: string;
      nodeFingerprint: string;
    };
    scopedNodeId = scopedLinked.nodeId;
    scopedProc = spawn(binaryPath, ["serve", "--state", scopedState], { stdio: "pipe" });
    await waitForPort("127.0.0.1", scopedPort);
    const scopedSummary = await registry.registerNode({
      nodeId: scopedLinked.nodeId,
      label: "Scoped-E2E",
      endpoint: `127.0.0.1:${scopedPort}`,
      nodeCertPem: scopedLinked.nodeCertPem,
      direction: "inbound",
      profile: "scoped-user",
    });
    expect(scopedSummary.status).toBe("online");
    expect(scopedSummary.fingerprint).toBe(scopedLinked.nodeFingerprint);

    // 2. Full-user node (remote exec + fs + chunked transfer + verified audit chain)
    const fullPort = await findFreePort();
    execFileSync(
      binaryPath,
      [
        "init",
        "--state",
        fullState,
        "--name",
        "Studio-E2E",
        "--profile",
        "full-user",
        "--listen",
        `127.0.0.1:${fullPort}`,
        "--roots",
        fullWorkDir,
      ],
      { stdio: "pipe" },
    );
    const fullOffer = await registry.createPairingOffer({ direction: "inbound" });
    const fullLinkJson = execFileSync(
      binaryPath,
      ["link", fullOffer.token, "--state", fullState, "--tenant", "aubrey", "--roots", fullWorkDir],
      { encoding: "utf8" },
    );
    const fullLinked = JSON.parse(fullLinkJson) as {
      nodeId: string;
      nodeCertPem: string;
      nodeFingerprint: string;
    };
    fullNodeId = fullLinked.nodeId;
    fullProc = spawn(binaryPath, ["serve", "--state", fullState], { stdio: "pipe" });
    await waitForPort("127.0.0.1", fullPort);
    const fullSummary = await registry.registerNode({
      nodeId: fullLinked.nodeId,
      label: "Studio-E2E",
      endpoint: `127.0.0.1:${fullPort}`,
      nodeCertPem: fullLinked.nodeCertPem,
      direction: "inbound",
      profile: "full-user",
    });
    expect(fullSummary.status).toBe("online");
    expect(fullSummary.fingerprint).toBe(fullLinked.nodeFingerprint);
  }, 60_000);

  afterAll(() => {
    scopedProc?.kill("SIGTERM");
    fullProc?.kill("SIGTERM");
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it("enforces scoped-user fs jail and refuses remote exec while full-user runs exec, chunked transfer, and verified Go ECDSA audit chain", async () => {
    // 1. Scoped-user node: fs inside root succeeds, escape rejected, remote exec refused
    const scopedFile = path.join(scopedWorkDir, "note.txt");
    await registry.fsOp(scopedNodeId, {
      action: "write",
      path: scopedFile,
      content: "scoped-fs-ok\n",
    });
    const scopedRead = (await registry.fsOp(scopedNodeId, {
      action: "read",
      path: scopedFile,
    })) as { content: string };
    expect(scopedRead.content).toContain("scoped-fs-ok");
    await expect(
      registry.fsOp(scopedNodeId, { action: "read", path: "/etc/hosts" }),
    ).rejects.toThrow(/outside granted roots/i);
    await expect(
      registry.execStart(scopedNodeId, {
        command: "echo should-not-run",
        cwd: scopedWorkDir,
      }),
    ).rejects.toThrow(/disabled under scoped-user/i);

    // 2. Full-user telemetry & toolchains
    const nodes = await registry.refreshNodes(fullNodeId);
    expect(nodes).toHaveLength(1);
    expect(nodes[0].status).toBe("online");
    expect(nodes[0].telemetry?.cpuCores).toBeGreaterThan(0);

    // 3. Full-user script write + managed remote exec + bounded wait
    const remoteScript = path.join(fullWorkDir, "render.sh");
    await registry.fsOp(fullNodeId, {
      action: "write",
      path: remoteScript,
      content: "#!/bin/sh\necho 'MIRA_4K_SHOT_OK'\n",
    });
    const started = (await registry.execStart(fullNodeId, {
      command: `sh "${remoteScript}" && echo "DONE"`,
      cwd: fullWorkDir,
      priority: "normal",
      memoryMiB: 256,
    })) as { jobId: string };
    let waitRes: { job: { state: string }; logChunk?: string; nextLogOffset: number } = {
      job: { state: "queued" },
      nextLogOffset: 0,
    };
    let combinedLogs = "";
    for (let i = 0; i < 10; i++) {
      waitRes = (await registry.execWait(fullNodeId, {
        jobId: started.jobId,
        logOffset: waitRes.nextLogOffset,
        timeoutSec: 5,
      })) as typeof waitRes;
      combinedLogs += waitRes.logChunk ?? "";
      if (waitRes.job.state === "succeeded") break;
    }
    expect(waitRes.job.state).toBe("succeeded");
    expect(combinedLogs).toContain("MIRA_4K_SHOT_OK");

    // 4. Multi-chunk (>4 MiB) push + pull with SHA-256 verification
    const localSrc = path.join(tmpDir, "source-clip.bin");
    const localPulled = path.join(tmpDir, "pulled-master.bin");
    const remoteDest = path.join(fullWorkDir, "master.bin");
    const bigBuf = Buffer.alloc(5 * 1024 * 1024, 0x5a);
    bigBuf.write("MIRA-HEADER", 0);
    writeFileSync(localSrc, bigBuf);
    const expectedSha = createHash("sha256").update(bigBuf).digest("hex");

    const pushed = await registry.transferPush(fullNodeId, localSrc, remoteDest, {
      hostId: "srv_m5lab_test",
    });
    expect(pushed.sha256).toBe(expectedSha);
    expect(pushed.bytes).toBe(bigBuf.length);

    const pulled = await registry.transferPull(fullNodeId, remoteDest, localPulled, {
      hostId: "srv_m5lab_test",
    });
    expect(pulled.sha256).toBe(expectedSha);
    expect(readFileSync(localPulled).equals(bigBuf)).toBe(true);

    // 5. Cross-language ECDSA P-256 audit hash-chain witness verification on both nodes!
    const fullAudit = await registry.syncAndListAudit(fullNodeId, 50);
    expect(fullAudit.verified).toBe(true);
    expect(fullAudit.error).toBeNull();
    expect(fullAudit.headSeq).toBeGreaterThanOrEqual(5);
    expect(fullAudit.entries.some((e) => e.action === "exec.submit")).toBe(true);
    expect(fullAudit.entries.some((e) => e.action === "transfer.complete")).toBe(true);

    const scopedAudit = await registry.syncAndListAudit(scopedNodeId, 50);
    expect(scopedAudit.verified).toBe(true);
    expect(scopedAudit.error).toBeNull();
    expect(
      scopedAudit.entries.some((e) => e.action === "exec.submit" && e.decision === "denied"),
    ).toBe(true);

    // 6. Host-initiated update policy enforcement & session RPC routing
    await expect(registry.updateNode(scopedNodeId, { dryRun: true })).rejects.toThrow(
      /host-initiated updates are disabled/i,
    );

    const emitted: SessionOutboundMessage[] = [];
    const stubRegistry = {
      updateNode: async (nodeId: string, opts?: { channel?: string; dryRun?: boolean }) => ({
        result: {
          accepted: false,
          status: "up_to_date",
          currentVersion: "26.12.15-beta.11",
          targetVersion: "26.12.15-beta.11",
          channel: opts?.channel ?? "beta",
          message: "Worker is already up to date",
        },
        node: (await registry.refreshNodes(nodeId))[0],
      }),
    } as unknown as ExecutionNodeRegistry;
    const session = new ExecutionNodeSession(stubRegistry, (msg) => emitted.push(msg));
    await session.dispatch({
      type: "nodes.update.request",
      requestId: "req_update_1",
      nodeId: fullNodeId,
      channel: "beta",
      dryRun: true,
    });
    expect(emitted).toHaveLength(1);
    expect(emitted[0].type).toBe("nodes.update.response");
    if (emitted[0].type === "nodes.update.response") {
      expect(emitted[0].payload.requestId).toBe("req_update_1");
      expect(emitted[0].payload.result.status).toBe("up_to_date");
      expect(emitted[0].payload.node.nodeId).toBe(fullNodeId);
    }
  }, 60_000);
});

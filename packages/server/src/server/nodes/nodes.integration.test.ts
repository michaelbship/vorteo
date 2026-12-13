import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ExecutionNodeRegistry } from "./registry.js";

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
  let nodeProc: ChildProcess | null = null;
  let registry: ExecutionNodeRegistry;
  let nodeWorkDir: string;
  let nodePort: number;
  let registeredNodeId: string;

  beforeAll(async () => {
    tmpDir = mkdtempSync(path.join(os.tmpdir(), "vorteo-node-e2e-"));
    const paseoHome = path.join(tmpDir, "host-home");
    const nodeState = path.join(tmpDir, "node-state");
    nodeWorkDir = path.join(tmpDir, "node-work");
    mkdirSync(paseoHome, { recursive: true, mode: 0o700 });
    mkdirSync(nodeWorkDir, { recursive: true, mode: 0o700 });

    // Compile the real Go vorteo-node binary directly from the repo!
    binaryPath = path.join(tmpDir, "vorteo-node");
    const goDir = path.resolve(import.meta.dirname, "../../../../../tools/vorteo-node");
    execFileSync("go", ["build", "-o", binaryPath, "./cmd/vorteo-node"], {
      cwd: goDir,
      stdio: "pipe",
    });

    nodePort = await findFreePort();
    execFileSync(
      binaryPath,
      [
        "init",
        "--state",
        nodeState,
        "--name",
        "Studio-E2E",
        "--profile",
        "scoped-user",
        "--listen",
        `127.0.0.1:${nodePort}`,
        "--roots",
        nodeWorkDir,
      ],
      { stdio: "pipe" },
    );

    // Host creates a pairing offer and links the Go node via real CLI `vorteo-node link`.
    registry = new ExecutionNodeRegistry(paseoHome, {
      serverId: "srv_m5lab_test",
      label: "M5 Lab Test Host",
    });
    const offer = await registry.createPairingOffer({ direction: "inbound" });
    const linkJson = execFileSync(
      binaryPath,
      ["link", offer.token, "--state", nodeState, "--tenant", "aubrey", "--roots", nodeWorkDir],
      { encoding: "utf8" },
    );
    const linked = JSON.parse(linkJson) as {
      nodeId: string;
      nodeCertPem: string;
      nodeFingerprint: string;
    };
    registeredNodeId = linked.nodeId;

    // Launch live Go vorteo-node daemon and wait until its TLS listener is bound.
    nodeProc = spawn(binaryPath, ["serve", "--state", nodeState], { stdio: "pipe" });
    await waitForPort("127.0.0.1", nodePort);

    const summary = await registry.registerNode({
      nodeId: linked.nodeId,
      label: "Studio-E2E",
      endpoint: `127.0.0.1:${nodePort}`,
      nodeCertPem: linked.nodeCertPem,
      direction: "inbound",
      profile: "scoped-user",
    });
    expect(summary.status).toBe("online");
    expect(summary.fingerprint).toBe(linked.nodeFingerprint);
  }, 60_000);

  afterAll(() => {
    nodeProc?.kill("SIGTERM");
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it("reads live telemetry, runs scoped fs + remote exec, transfers multi-chunk verified file, and verifies Go ECDSA audit chain", async () => {
    // 1. Telemetry & toolchains
    const nodes = await registry.refreshNodes(registeredNodeId);
    expect(nodes).toHaveLength(1);
    expect(nodes[0].status).toBe("online");
    expect(nodes[0].telemetry?.cpuCores).toBeGreaterThan(0);

    // 2. Scoped FS write + read + search + jail escape rejection
    const remoteScript = path.join(nodeWorkDir, "render.sh");
    await registry.fsOp(registeredNodeId, {
      action: "write",
      path: remoteScript,
      content: "#!/bin/sh\necho 'MIRA_4K_SHOT_OK'\n",
    });
    const readRes = (await registry.fsOp(registeredNodeId, {
      action: "read",
      path: remoteScript,
    })) as { content: string };
    expect(readRes.content).toContain("MIRA_4K_SHOT_OK");

    await expect(
      registry.fsOp(registeredNodeId, { action: "read", path: "/etc/hosts" }),
    ).rejects.toThrow(/outside granted roots/i);

    // 3. Managed remote exec + bounded wait
    const started = (await registry.execStart(registeredNodeId, {
      command: `sh "${remoteScript}" && echo "DONE"`,
      cwd: nodeWorkDir,
      priority: "normal",
      memoryMiB: 256,
    })) as { jobId: string };
    let waitRes: { job: { state: string }; logChunk?: string; nextLogOffset: number } = {
      job: { state: "queued" },
      nextLogOffset: 0,
    };
    let combinedLogs = "";
    for (let i = 0; i < 10; i++) {
      waitRes = (await registry.execWait(registeredNodeId, {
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
    const remoteDest = path.join(nodeWorkDir, "master.bin");
    const bigBuf = Buffer.alloc(5 * 1024 * 1024, 0x5a);
    bigBuf.write("MIRA-HEADER", 0);
    writeFileSync(localSrc, bigBuf);
    const expectedSha = createHash("sha256").update(bigBuf).digest("hex");

    const pushed = await registry.transferPush(registeredNodeId, localSrc, remoteDest, {
      hostId: "srv_m5lab_test",
    });
    expect(pushed.sha256).toBe(expectedSha);
    expect(pushed.bytes).toBe(bigBuf.length);

    const pulled = await registry.transferPull(registeredNodeId, remoteDest, localPulled, {
      hostId: "srv_m5lab_test",
    });
    expect(pulled.sha256).toBe(expectedSha);
    expect(readFileSync(localPulled).equals(bigBuf)).toBe(true);

    // 5. Cross-language ECDSA P-256 audit hash-chain witness verification!
    const auditRes = await registry.syncAndListAudit(registeredNodeId, 50);
    expect(auditRes.verified).toBe(true);
    expect(auditRes.error).toBeNull();
    expect(auditRes.headSeq).toBeGreaterThanOrEqual(5);
    expect(auditRes.entries.some((e) => e.action === "exec.submit")).toBe(true);
    expect(auditRes.entries.some((e) => e.action === "transfer.complete")).toBe(true);
  }, 60_000);
});

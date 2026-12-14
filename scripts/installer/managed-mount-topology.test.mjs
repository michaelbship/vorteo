import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import {
  MANAGED_MOUNT_TOPOLOGY_FILE,
  writeBoundedManagedMountTopology,
  writeManagedMountTopology,
} from "./managed-mount-topology.mjs";

test("the native producer records read-only and writable mounts and refuses a partial inventory", async (t) => {
  const directory = realpathSync(mkdtempSync(path.join(tmpdir(), "vorteo-topology-")));
  const root = path.join(directory, "host");
  const shared = path.join(directory, "shared");
  const release = path.join(directory, "dev-release");
  for (const folder of [root, shared, release]) mkdirSync(folder, { mode: 0o700 });
  const socket = path.join(directory, "docker.sock");
  const listener = createServer().listen(socket);
  t.after(async () => {
    await new Promise((resolve) => listener.close(resolve));
    rmSync(directory, { force: true, recursive: true });
  });
  await once(listener, "listening");
  const devId = "a".repeat(64);
  const gateId = "b".repeat(64);
  function row(Id, service, mounts) {
    return {
      Id,
      Name: `/demo-${service}-1`,
      State: { Status: "running", StartedAt: "2026-11-28T12:00:00Z" },
      Config: {
        Labels: { "com.docker.compose.project": "demo", "com.docker.compose.service": service },
      },
      HostConfig: {
        Privileged: false,
        CapDrop: ["ALL"],
        NetworkMode: "demo_environment",
        PortBindings: null,
      },
      NetworkSettings: { Networks: {}, Ports: null },
      Mounts: mounts,
    };
  }
  function bind(Source, Destination, RW) {
    return { Type: "bind", Source, Destination, RW, Propagation: "rprivate" };
  }
  const rows = [
    row(devId, "paseo", [bind(shared, "/workspace", true), bind(release, "/dev-release", false)]),
    row(gateId, "gate", []),
  ];
  rows[0].HostConfig.Binds = [`${release}:/dev-release:ro`];
  let incomplete = false;
  let observeNewBoot = false;
  let selections = 0;
  const command = async (_binary, raw) => {
    if (raw[0] === "context") return `unix://${socket}`;
    assert.deepEqual(raw.slice(0, 2), ["--host", `unix://${socket}`]);
    const args = raw.slice(2);
    if (args[0] === "info") return "fixture-engine";
    if (args[1] === "--type") {
      if (observeNewBoot && ++selections === 2) {
        return JSON.stringify({
          ...rows[0],
          State: { Status: "running", StartedAt: "2026-11-28T12:01:00Z" },
        });
      }
      return JSON.stringify(rows[0]);
    }
    if (args[0] === "inspect") return JSON.stringify(rows);
    if (args[1] === "--all" && incomplete) return devId;
    assert.equal(args[0], "ps");
    return `${devId}\n${gateId}`;
  };
  const options = {
    root,
    docker: "/fixture/docker",
    command,
    binding: {
      installationId: "installation",
      hostServerId: "host",
      devServerId: "dev",
      containerName: "demo-paseo-1",
    },
    async readDevId(id, endpoint) {
      assert.equal(id, devId);
      assert.equal(endpoint, socket);
      return "dev";
    },
  };
  await writeManagedMountTopology(options);
  const file = path.join(root, MANAGED_MOUNT_TOPOLOGY_FILE);
  const saved = readFileSync(file, "utf8");
  const proof = JSON.parse(saved);
  const gateLabels = rows[1].Config.Labels;
  gateLabels["com.docker.compose.service"] = "other";
  await assert.rejects(writeManagedMountTopology(options), /managed Dev and gate containers/);
  gateLabels["com.docker.compose.service"] = "gate";
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(
    proof.containers[0].mounts.map(({ source, readWrite }) => [source, readWrite]).sort(),
    [
      [release, false],
      [shared, true],
    ],
  );
  await assert.rejects(
    writeManagedMountTopology({ ...options, readDevId: async () => "wrong" }),
    /incomplete or changed/,
  );
  await assert.rejects(
    writeBoundedManagedMountTopology({
      ...options,
      beforePublish() {
        throw new Error("Observation expired before publication");
      },
    }),
    /expired before publication/,
  );
  incomplete = true;
  await assert.rejects(writeManagedMountTopology(options), /incomplete or changed/);
  incomplete = false;
  rows[0].HostConfig.Binds.push(`${root}:/unrecorded:ro`);
  await assert.rejects(writeManagedMountTopology(options), /incomplete or changed/);
  rows[0].HostConfig.Binds.pop();
  observeNewBoot = true;
  await assert.rejects(writeManagedMountTopology(options), /incomplete or changed/);
  assert.equal(readFileSync(file, "utf8"), saved);
});

import { mkdtemp, realpath, rm, writeFile, symlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createDevEnvironmentLifecycle } from "./dev-environment-lifecycle.js";
import { readDevEnvironmentRecord } from "./dev-environment-state.js";
import type { DevDockerCommand } from "./dev-environment-docker.js";

const installId = "00000000-0000-4000-8000-000000000001";
const id = "1".repeat(64);
const image = "sha256:" + "7".repeat(64);
let dir: string;
let configFile: string;
let setupFile: string;
beforeEach(async () => {
  dir = await realpath(await mkdtemp(path.join(os.tmpdir(), "dev-environment-test-")));
  configFile = path.join(dir, "coordinator.json");
  setupFile = path.join(dir, "setup.json");
  await writeFile(
    configFile,
    JSON.stringify({
      public: {
        version: 1,
        installationId: installId,
        origin: "https://example.test",
        environments: [
          { kind: "host", serverId: "host", endpoint: "localhost:1", useTls: false },
          { kind: "container", serverId: "dev", endpoint: "localhost:2", useTls: false },
        ],
      },
      webDistDir: "/fixture/web",
      stateDir: dir,
      listenPort: 4000,
      ownerPasswordHash: "$2-fixture",
      hostAgentTokenHash: "a".repeat(64),
      containerAgentTokenHash: "b".repeat(64),
      host: {
        endpoint: "127.0.0.1:1",
        password: "host",
        launchdService: "gui/501/local.vorteo.fixture.host",
      },
      container: { endpoint: "127.0.0.1:2", password: "dev" },
      deployment: { installRoot: dir, sourceDirectory: dir, containerDirectory: dir },
    }),
    { mode: 0o600 },
  );
  await writeFile(
    setupFile,
    JSON.stringify({
      configurationFile: configFile,
      docker: "/bin/docker",
      socket: "/var/run/docker.sock",
      containerId: id,
    }),
    { mode: 0o600 },
  );
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function fixture() {
  const state = {
    present: id,
    running: false,
    online: true,
    failRecovery: false,
    failActivation: false,
    loseRemoveAcknowledgement: false,
  };
  const run = vi.fn<DevDockerCommand>(async (_engine, args) => {
    if (!state.online) throw new Error("unavailable");
    switch (args[1]) {
      case "ls":
        return state.present;
      case "inspect":
        return JSON.stringify({
          Id: state.present,
          State: { Running: state.running },
          Config: { Labels: {} },
        });
      case "stop":
        expect(args).toEqual(["container", "stop", "-t", "90", id]);
        state.running = false;
        return id;
      case "commit":
        if (state.failRecovery) throw new Error("disk full");
        return image;
      case "rm":
        expect(args).toEqual(["container", "rm", id]);
        state.present = "";
        if (state.loseRemoveAcknowledgement) throw new Error("lost reply");
        return id;
      default:
        throw new Error("Unexpected Docker command");
    }
  });
  const inspectResume = vi.fn(async () => {});
  const assertIdle = vi.fn(async () => {});
  const activateConfig = vi.fn(async () => {
    if (state.failActivation) throw new Error("queue unavailable");
  });
  const create = () =>
    createDevEnvironmentLifecycle({
      configFile,
      setupFile,
      assertIdle,
      activateConfig,
      inspectResume,
      dockerCommand: run,
    });
  return { state, run, inspectResume, assertIdle, activateConfig, create };
}
it("ignores Dev without calling Docker, persists across starts and rejects stale owner requests", async () => {
  const f = fixture(),
    service = f.create(),
    original = service.status();
  f.state.online = false;
  expect(await service.transition({ action: "ignore", revision: original.revision })).toMatchObject(
    { state: "ignored", environmentId: "dev" },
  );
  expect(f.run).not.toHaveBeenCalled();
  expect(readDevEnvironmentRecord(dir, installId)?.state).toBe("ignored");
  expect(f.create().status()).toEqual(service.status());
  await expect(
    service.transition({ action: "resume", revision: original.revision }),
  ).rejects.toThrow(/Refresh/);
  await expect(
    service.transition({ action: "resume", revision: service.status().revision }),
  ).rejects.toThrow();
  f.state.online = true;
  f.state.running = true;
  f.state.present = "2".repeat(64);
  await expect(
    service.transition({ action: "resume", revision: service.status().revision }),
  ).rejects.toThrow(/replacement/);
  f.state.present = id;
  expect(
    await service.transition({ action: "resume", revision: service.status().revision }),
  ).toMatchObject({ state: "active" });
  expect(f.inspectResume).toHaveBeenCalledOnce();
  expect(readDevEnvironmentRecord(dir, installId)).toBeUndefined();
});
it("keeps Host independent while removing offline and preserves the writable layer before exact-ID removal", async () => {
  const f = fixture(),
    service = f.create();
  await expect(
    service.transition({ action: "remove", revision: service.status().revision }),
  ).rejects.toThrow(/Confirm/);
  f.state.online = false;
  expect(
    await service.transition({
      action: "remove",
      revision: service.status().revision,
      confirmRemoval: true,
    }),
  ).toMatchObject({ state: "removing" });
  f.state.online = true;
  f.state.failRecovery = true;
  expect(
    await service.transition({ action: "retry", revision: service.status().revision }),
  ).toMatchObject({ state: "removing" });
  expect(f.state.present).toBe(id);
  f.state.failRecovery = false;
  expect(
    await f.create().transition({ action: "retry", revision: service.status().revision }),
  ).toMatchObject({ state: "removed", recoveryImageId: image });
  expect(f.run.mock.calls.flatMap(([, args]) => args)).not.toContain("-v");
  await expect(
    service.transition({ action: "resume", revision: service.status().revision }),
  ).rejects.toThrow(/Only an ignored/);
  const calls = f.run.mock.calls.length;
  await service.transition({ action: "retry", revision: service.status().revision });
  expect(f.run).toHaveBeenCalledTimes(calls);
});
it("cannot remove a replacement or running container without evidence it has drained", async () => {
  const f = fixture(),
    service = f.create();
  f.state.present = "2".repeat(64);
  const pending = await service.transition({
    action: "remove",
    revision: service.status().revision,
    confirmRemoval: true,
  });
  expect(pending.detail).toMatch(/replacement/);
  f.state.present = id;
  f.state.running = true;
  expect(
    (await service.transition({ action: "retry", revision: service.status().revision })).detail,
  ).toMatch(/Stop the managed/);
  expect(f.run.mock.calls.map(([, args]) => args[1])).not.toContain("rm");
});
it("does not mutate during an update; retry after a failed activation reuses the persistent choice", async () => {
  const f = fixture(),
    service = f.create(),
    initial = service.status().revision;
  f.assertIdle.mockRejectedValueOnce(new Error("busy"));
  await expect(service.transition({ action: "ignore", revision: initial })).rejects.toThrow(/busy/);
  expect(service.status().revision).toBe(initial);
  f.state.failActivation = true;
  await expect(service.transition({ action: "ignore", revision: initial })).rejects.toThrow(
    /queue unavailable/,
  );
  expect(service.status().state).toBe("ignored");
  f.state.failActivation = false;
  await service.transition({ action: "retry", revision: service.status().revision });
  expect(f.run).not.toHaveBeenCalled();
});
it("refuses a dangling or invalid state entry instead of restoring Dev", async () => {
  const file = path.join(dir, "dev-environment.json");
  await symlink(path.join(dir, "absent"), file);
  expect(() => readDevEnvironmentRecord(dir, installId)).toThrow();
  await rm(file);
  await writeFile(file, "{}", { mode: 0o600 });
  expect(() => readDevEnvironmentRecord(dir, installId)).toThrow();
});

it("stops only inside the acquired idle hold and recovers a lost removal reply", async () => {
  const f = fixture();
  f.state.running = true;
  f.state.loseRemoveAcknowledgement = true;
  const hold = vi.fn(async (_config: unknown, target: string, stop: () => Promise<void>) => {
    expect(target).toBe(id);
    expect(f.state.running).toBe(true);
    await stop();
    expect(f.state.running).toBe(false);
  });
  const service = createDevEnvironmentLifecycle({
    configFile,
    setupFile,
    assertIdle: f.assertIdle,
    activateConfig: f.activateConfig,
    withIdleContainer: hold,
    dockerCommand: f.run,
  });
  const steps: string[] = [];
  const pending = await service.transition(
    {
      action: "remove",
      confirmRemoval: true,
      revision: service.status().revision,
    },
    (progress) => {
      if (progress.removalStep) steps.push(progress.removalStep);
    },
  );
  expect(steps).toEqual(["image", "remove"]);
  expect(pending).toMatchObject({ state: "removing", recoveryImageId: image });
  expect(f.state.present).toBe("");
  expect(
    await f.create().transition({ action: "retry", revision: pending.revision }),
  ).toMatchObject({ state: "removed", recoveryImageId: image });
  expect(hold).toHaveBeenCalledOnce();
  expect(f.run.mock.calls.filter(([, args]) => args[1] === "rm")).toHaveLength(1);
});

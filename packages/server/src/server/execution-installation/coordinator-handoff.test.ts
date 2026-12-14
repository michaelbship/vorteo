import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import {
  runCoordinatorConfigChange,
  runDevEnvironmentHandoff,
  type DevEnvironmentHandoffPlan,
  runCoordinatorSwap,
  type CoordinatorSwapPlan,
  type SwapPorts,
} from "./coordinator-handoff.js";

const plan: CoordinatorSwapPlan = {
  kind: "coordinator-swap",
  id: "00000000-0000-4000-8000-000000000001",
  releaseLink: "/vorteo/host/coordinator-current",
  previous: "/vorteo/host/releases/old",
  next: "/vorteo/host/releases/new",
  services: {
    coordinator: { launchdService: "gui/501/local.vorteo.fixture.installation" },
    host: { launchdService: "gui/501/local.vorteo.fixture.host" },
  },
  health: {
    url: "http://127.0.0.1:4000/api/installation/health",
    installationId: "00000000-0000-4000-8000-0000000000aa",
    previousPid: 100,
  },
  outcomeFile: "/vorteo/state/coordinator/upgrades/x/coordinator-handoff.json",
  timeoutMs: 5000,
};

/** A fake clock and coordinator: `healthy(target)` decides whether that release answers. */
function ports(healthy: (target: string) => boolean) {
  let clock = 0;
  let link = plan.previous;
  let pid = 100;
  const calls: string[] = [];
  const fake: SwapPorts = {
    now: () => new Date(clock),
    sleep: async (ms) => {
      clock += ms;
    },
    readLink: () => link,
    pointLink: (_link, target) => {
      calls.push(`link ${target}`);
      link = target;
    },
    fetchHealth: async () => {
      if (!healthy(link)) throw new Error("connection refused");
      return { installationId: plan.health.installationId, pid };
    },
    services: {
      stop: async () => undefined,
      start: async () => undefined,
      restart: async (service) => {
        calls.push(`restart ${service}`);
        pid += 1;
      },
    },
  };
  return { fake, calls };
}

test("selects the new release and succeeds when a new coordinator answers", async () => {
  const { fake, calls } = ports(() => true);
  const outcome = await runCoordinatorSwap(plan, fake);
  expect(outcome.status).toBe("succeeded");
  expect(calls).toEqual([`link ${plan.next}`, "restart coordinator"]);
});

test("rolls back to the previous release when the new coordinator never becomes ready", async () => {
  const { fake, calls } = ports((target) => target === plan.previous);
  const outcome = await runCoordinatorSwap(plan, fake);
  expect(outcome.status).toBe("rolled-back");
  expect(calls).toEqual([
    `link ${plan.next}`,
    "restart coordinator",
    `link ${plan.previous}`,
    "restart coordinator",
  ]);
});

test("refuses to act when the release link moved", async () => {
  const { fake, calls } = ports(() => true);
  fake.readLink = () => "/elsewhere";
  expect((await runCoordinatorSwap(plan, fake)).status).toBe("failed");
  expect(calls).toEqual([]);
});

test.each(["before switch", "before restore"])(
  "a Lab handoff observes the installer lock %s",
  async (phase) => {
    const root = mkdtempSync(path.join(os.tmpdir(), "lab-handoff-"));
    try {
      const directory = path.join(root, "state");
      mkdirSync(directory);
      const hold = () => writeFileSync(path.join(directory, "upgrade.lock"), "");
      const { fake, calls } = ports(() => true);
      if (phase === "before switch") hold();
      else
        fake.fetchHealth = async () => {
          hold();
          throw new Error("Coordinator did not become ready");
        };
      const outcome = await runCoordinatorSwap(
        Object.assign({}, plan, { labInstallRoot: root }),
        fake,
      );
      expect(outcome).toMatchObject({
        status: "failed",
        detail: expect.stringMatching(/Installer or Dev environment/),
      });
      expect(calls).toEqual(
        phase === "before switch" ? [] : [`link ${plan.next}`, "restart coordinator"],
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test("a failed coordinator readiness wait preserves an external selection", async () => {
  const { fake, calls } = ports(() => false);
  fake.fetchHealth = async () => {
    fake.readLink = () => "/releases/external";
    throw new Error("Coordinator did not become ready");
  };
  const outcome = await runCoordinatorSwap(plan, fake);
  expect(outcome).toMatchObject({
    status: "failed",
    detail: expect.stringContaining("left in place"),
  });
  expect(calls).toEqual([`link ${plan.next}`, "restart coordinator"]);
});

test("a Lab handoff restores the coordinator after a transient installer lock clears", async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "lab-handoff-"));
  try {
    const state = path.join(root, "state");
    mkdirSync(state);
    const lock = path.join(state, "upgrade.lock");
    const { fake, calls } = ports((target) => target === plan.previous);
    const health = fake.fetchHealth;
    fake.fetchHealth = async (url) => {
      if (fake.readLink(plan.releaseLink) === plan.next) writeFileSync(lock, "");
      return health(url);
    };
    const sleep = fake.sleep;
    fake.sleep = async (ms) => {
      if (ms === 500) renameSync(lock, path.join(state, "installer-refused"));
      await sleep(ms);
    };
    const outcome = await runCoordinatorSwap({ ...plan, labInstallRoot: root }, fake);
    expect(outcome.status).toBe("rolled-back");
    expect(calls).toEqual([
      `link ${plan.next}`,
      "restart coordinator",
      `link ${plan.previous}`,
      "restart coordinator",
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("restores the previous configuration when the coordinator fails on the new one", async () => {
  let config = "new";
  const { fake, calls } = ports(() => config === "old");
  const outcome = await runCoordinatorConfigChange(
    {
      kind: "coordinator-config",
      id: plan.id,
      configFile: "/vorteo/host/coordinator.json",
      backupFile: "/vorteo/state/coordinator/custom-domain/x/coordinator.json.before",
      services: plan.services,
      health: plan.health,
      outcomeFile: "/vorteo/state/coordinator/custom-domain/x/outcome.json",
      timeoutMs: plan.timeoutMs,
    },
    {
      ...fake,
      restoreFile: (backup, file) => {
        calls.push(`restore ${backup} -> ${file}`);
        config = "old";
      },
    },
  );
  expect(outcome.status).toBe("rolled-back");
  expect(calls).toEqual([
    "restart coordinator",
    "restore /vorteo/state/coordinator/custom-domain/x/coordinator.json.before -> /vorteo/host/coordinator.json",
    "restart coordinator",
  ]);
});

const devPlan: DevEnvironmentHandoffPlan = {
  kind: "dev-environment",
  id: plan.id,
  services: plan.services,
  health: { ...plan.health, devEnabled: false },
  outcomeFile: plan.outcomeFile,
  timeoutMs: plan.timeoutMs,
  dispatchBy: 1000,
};

test.each([true, false])(
  "verifies the Dev setting in a newly started coordinator (%s)",
  async (adoptsSetting) => {
    const { fake, calls } = ports(() => true);
    const health = fake.fetchHealth;
    fake.fetchHealth = async (url) => ({
      ...((await health(url)) as { pid: number }),
      devEnabled: !calls.length || !adoptsSetting,
    });
    const result = await runDevEnvironmentHandoff(devPlan, fake);
    expect(result.status).toBe(adoptsSetting ? "succeeded" : "failed");
    expect(calls).toEqual(["restart coordinator"]);
  },
);

test.each([
  { pid: 101, devEnabled: false, status: "succeeded" },
  { pid: 101, devEnabled: true, status: "failed" },
  { pid: 100, devEnabled: undefined, status: "failed" },
])(
  "retained Dev requests never restart an unexpected or unverified process: %o",
  async ({ pid, devEnabled, status }) => {
    const { fake, calls } = ports(() => true);
    fake.fetchHealth = async () => ({
      installationId: plan.health.installationId,
      pid,
      devEnabled,
    });
    expect((await runDevEnvironmentHandoff(devPlan, fake)).status).toBe(status);
    expect(calls).toEqual([]);
  },
);

test("a delayed helper cannot restart the coordinator after its dispatch deadline", async () => {
  const { fake, calls } = ports(() => true);
  fake.fetchHealth = async () => ({
    installationId: plan.health.installationId,
    pid: 100,
    devEnabled: true,
  });
  fake.now = () => new Date(devPlan.dispatchBy + 1);
  expect((await runDevEnvironmentHandoff(devPlan, fake)).status).toBe("failed");
  expect(calls).toEqual([]);
});

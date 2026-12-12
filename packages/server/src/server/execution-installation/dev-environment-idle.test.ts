import { afterEach, expect, it, vi } from "vitest";
import type { InstallationConfig } from "./config.js";
import { withIdleDevContainer } from "./dev-environment-idle.js";
const { connect } = vi.hoisted(() => ({ connect: vi.fn() }));
vi.mock("./daemon.js", () => ({ connectInstallationDaemon: connect }));
const config = {
  public: { environments: [{ kind: "container", serverId: "dev" }] },
} as InstallationConfig;
afterEach(() => vi.clearAllMocks());

function daemon(serverId: string, becomesBusy = false) {
  const calls: string[] = [];
  let hold: string | null = null;
  connect.mockResolvedValue({
    getLastServerInfoMessage: () => ({
      serverId,
      features: { idleRestart: true, restartDrainObservation: true },
    }),
    close: async () => calls.push("close"),
    restartServer: async (
      _a: unknown,
      _b: unknown,
      req: { idleMode: string; restartDrainId?: string },
    ) => {
      calls.push(req.idleMode);
      if (req.idleMode === "inspect")
        return {
          impact: {
            restartDrainId: hold,
            agents: hold && becomesBusy ? [{ id: "working" }] : [],
            pendingStarts: 0,
          },
        };
      if (req.idleMode === "drain") hold = req.restartDrainId ?? null;
      if (req.idleMode === "cancel-drain") expect(req.restartDrainId).toBe(hold);
      return { accepted: true };
    },
  });
  return calls;
}

it("stops only after verifying this daemon's own idle hold", async () => {
  const calls = daemon("dev");
  await withIdleDevContainer(config, "id", async () => {
    calls.push("stop");
  });
  expect(calls).toEqual(["inspect", "drain", "inspect", "stop", "close"]);
});
it("releases its hold if a turn started before drain", async () => {
  const calls = daemon("dev", true);
  const stop = vi.fn();
  await expect(withIdleDevContainer(config, "id", stop)).rejects.toThrow("idle hold");
  expect(stop).not.toHaveBeenCalled();
  expect(calls).toEqual(["inspect", "drain", "inspect", "cancel-drain", "close"]);
});
it("refuses a different daemon before sending a hold", async () => {
  const calls = daemon("other");
  await expect(withIdleDevContainer(config, "id", vi.fn())).rejects.toThrow("does not match");
  expect(calls).toEqual(["close"]);
});

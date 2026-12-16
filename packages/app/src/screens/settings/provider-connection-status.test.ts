import { describe, expect, it, vi } from "vitest";
import {
  classifyEnvironment,
  describeConnectionStatus,
  needsAttention,
} from "./provider-connection-status";

const host = { kind: "host", serverId: "host" } as const;
const dev = { kind: "container", serverId: "dev" } as const;

function state(environment: typeof host | typeof dev, kind: string, label = kind) {
  return { environment, kind, label } as Parameters<typeof describeConnectionStatus>[0][number];
}

describe("describeConnectionStatus", () => {
  it("collapses matching environments into one status", () => {
    expect(describeConnectionStatus([state(host, "ready"), state(dev, "ready")])).toBe(
      "Ready everywhere",
    );
    expect(describeConnectionStatus([state(host, "ready")])).toBe("Ready");
  });

  it("names only the environment that differs", () => {
    expect(
      describeConnectionStatus([state(host, "ready"), state(dev, "attention", "Needs sign-in")]),
    ).toBe("Ready in Host · Legacy container: Needs sign-in");
  });

  it("reports opt-outs without calling the connection broken", () => {
    expect(describeConnectionStatus([state(host, "ready"), state(dev, "excluded", "Off")])).toBe(
      "Ready in Host · Off in Legacy container",
    );
  });

  it("shows where a connection has not been set up", () => {
    expect(describeConnectionStatus([state(host, "ready"), state(dev, "none")])).toBe(
      "Ready in Host · Not set up in Legacy container",
    );
    expect(describeConnectionStatus([state(host, "none")])).toBe("Not set up yet");
  });
});

describe("first-load classification", () => {
  it("checks missing entries only until the first load settles", () => {
    const input = {
      on: true,
      bound: true,
      excluded: false,
      connected: true,
      needsSignIn: false,
      entry: undefined,
    };
    expect(classifyEnvironment({ ...input, settled: false }).label).toBe("Checking");
    expect(classifyEnvironment({ ...input, settled: true }).label).toBe("Not installed");
  });
});

it("retires the Host access notice after sign-out or grant expiry", ({ onTestFinished }) => {
  vi.useFakeTimers({ toFake: ["Date"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  vi.setSystemTime(100);
  const entry = {
    status: "error",
    enabled: true,
    error: "host-access-error",
    hostCredentialUnavailable: true,
    hostGrantExpiresAt: 200,
  } as const;
  const input = {
    on: true,
    bound: true,
    excluded: false,
    connected: true,
    needsSignIn: false,
    entry,
    settled: true,
  };

  expect(classifyEnvironment(input).error).toBe(entry.error);
  expect(classifyEnvironment({ ...input, credentialsMissing: true }).error).toBeNull();
  vi.setSystemTime(200);
  expect(classifyEnvironment(input).error).toBeNull();
});

/** One classified environment, shaped like the states describeConnectionStatus reads. */
function placed(
  environment: typeof host | typeof dev,
  classified: ReturnType<typeof classifyEnvironment>,
) {
  return { ...classified, environment } as ReturnType<typeof classifyEnvironment> &
    Parameters<typeof describeConnectionStatus>[0][number];
}

describe("a connection switched off", () => {
  const signedOut = {
    status: "error",
    enabled: true,
    error: "Claude is not connected. Connect your subscription in Providers settings.",
  } as const;
  const input = {
    on: true,
    bound: true,
    excluded: false,
    connected: true,
    needsSignIn: false,
    entry: signedOut,
    settled: true,
  };

  it("reads Off with no error, while the same failure on a connection that is on stays red", () => {
    const off = placed(host, classifyEnvironment({ ...input, on: false }));
    // An environment without the connection still says so.
    expect(classifyEnvironment({ ...input, on: false, bound: false }).label).toBe("Not set up");
    expect(off).toMatchObject({ kind: "off", label: "Off", error: null });
    expect(needsAttention([off])).toBe(false);
    expect(describeConnectionStatus([off, placed(dev, off)], false)).toBe("Off");
    // Also when the connection has no binding in any environment yet.
    expect(describeConnectionStatus([state(host, "none"), state(dev, "none")], false)).toBe("Off");

    const on = classifyEnvironment(input);
    expect(on).toMatchObject({ kind: "attention", label: "Error", error: signedOut.error });
    expect(needsAttention([on])).toBe(true);
  });

  it("reads Checking, not Disabled or a cached sign-in problem, while the daemon catches up with a switch turned on", () => {
    const catchingUp = { status: "unavailable", enabled: false } as const;
    expect(classifyEnvironment({ ...input, entry: catchingUp })).toMatchObject({
      kind: "loading",
      label: "Checking",
      error: null,
      // Its sign-in action waits for the daemon too.
      catchingUp: true,
    });
    expect(classifyEnvironment(input).catchingUp).toBeUndefined();
    expect(classifyEnvironment({ ...input, needsSignIn: true, entry: catchingUp })).toMatchObject({
      kind: "loading",
      label: "Checking",
    });
    // A saved Dev exclusion stays visible beside it.
    const hostChecking = placed(host, classifyEnvironment({ ...input, entry: catchingUp }));
    const devExcluded = placed(dev, classifyEnvironment({ ...input, excluded: true }));
    expect(describeConnectionStatus([hostChecking, devExcluded])).toBe(
      "Checking · Off in Legacy container",
    );
  });
});

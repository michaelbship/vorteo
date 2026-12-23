import { afterEach, expect, test, vi } from "vitest";
import { JSDOM } from "jsdom";
import {
  installationDefaultServerId,
  installationEnvironmentKinds,
  installationHasDev,
  readExecutionInstallation,
  readRetiredExecutionEnvironmentId,
} from "./policy";

afterEach(() => vi.unstubAllGlobals());
test.each(["invalid", "wrong-origin"])(
  "reports %s descriptor failures without suppressing validation",
  (kind) => {
    const dom = new JSDOM("", { url: "http://localhost:6770" });
    vi.stubGlobal("window", dom.window);
    vi.stubGlobal("CustomEvent", dom.window.CustomEvent);
    const descriptor =
      kind === "invalid"
        ? { private: "hidden" }
        : {
            version: 1,
            installationId: "11111111-1111-4111-8111-111111111111",
            origin: "https://installation.example",
            environments: [
              { kind: "host", serverId: "host", endpoint: "host.example", useTls: true },
              { kind: "container", serverId: "dev", endpoint: "dev.example", useTls: true },
            ],
          };
    vi.stubGlobal("__VORTEO_EXECUTION_INSTALLATION__", descriptor);
    const events: unknown[] = [];
    dom.window.addEventListener("vorteo-boot-failed", (event) =>
      events.push((event as CustomEvent).detail),
    );
    expect(() => readExecutionInstallation()).toThrow();
    expect(events).toEqual([
      kind === "invalid" ? "installation-invalid" : "installation-origin-mismatch",
    ]);
    dom.window.close();
  },
);

test("Host-only installations have no Dev and list only the Host", () => {
  const host = { kind: "host", serverId: "host", endpoint: "host.example", useTls: true } as const;
  const dev = {
    kind: "container",
    serverId: "dev",
    endpoint: "dev.example",
    useTls: true,
  } as const;
  const base = {
    version: 1,
    installationId: "11111111-1111-4111-8111-111111111111",
    origin: "https://installation.example",
  } as const;
  const hostOnly = { ...base, environments: [host] };
  const both = { ...base, environments: [dev, host] };
  expect(installationHasDev(hostOnly)).toBe(false);
  expect(installationHasDev(both)).toBe(true);
  expect(installationHasDev(null)).toBe(false);
  expect(installationEnvironmentKinds(hostOnly)).toEqual(["host"]);
  expect(installationEnvironmentKinds(both)).toEqual(["host"]);
  expect(installationEnvironmentKinds(null)).toEqual(["host"]);
  const dom = new JSDOM("", { url: base.origin });
  vi.stubGlobal("window", dom.window);
  vi.stubGlobal("__VORTEO_EXECUTION_INSTALLATION__", both);
  expect(readExecutionInstallation()?.environments).toEqual([host]);
  expect(readExecutionInstallation("constraints")?.environments).toEqual([dev, host]);
  dom.window.close();
  expect(installationDefaultServerId(both)).toBe("host");
  expect(installationDefaultServerId(hostOnly)).toBe("host");
});

test("readRetiredExecutionEnvironmentId reads only a non-empty string global on web", () => {
  const dom = new JSDOM("", { url: "https://installation.example" });
  vi.stubGlobal("window", dom.window);
  expect(readRetiredExecutionEnvironmentId()).toBeNull();
  vi.stubGlobal("__VORTEO_RETIRED_ENVIRONMENT_ID__", "   ");
  expect(readRetiredExecutionEnvironmentId()).toBeNull();
  vi.stubGlobal("__VORTEO_RETIRED_ENVIRONMENT_ID__", 123);
  expect(readRetiredExecutionEnvironmentId()).toBeNull();
  vi.stubGlobal("__VORTEO_RETIRED_ENVIRONMENT_ID__", " srv_retired_dev ");
  expect(readRetiredExecutionEnvironmentId()).toBe("srv_retired_dev");
  dom.window.close();
});

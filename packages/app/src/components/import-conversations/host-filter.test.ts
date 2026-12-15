import { describe, expect, it, vi } from "vitest";
import type { ExecutionInstallation } from "@getpaseo/protocol/execution-installation";

vi.mock("@/execution-installation/policy", () => ({
  findInstallationEnvironment: (installation: ExecutionInstallation | null, serverId: string) =>
    installation?.environments.find((environment) => environment.serverId === serverId) ?? null,
  readExecutionInstallation: () => null,
}));

import { filterImportableConversationHosts, isImportableConversationHost } from "./host-filter";

function makeInstallation(
  environments: ExecutionInstallation["environments"],
): ExecutionInstallation {
  return {
    version: 1,
    installationId: "inst-1",
    origin: "https://vorteo.example.test",
    environments,
  };
}

describe("import-conversations host filter", () => {
  it("excludes legacy Dev container environments from conversation import", () => {
    const installation = makeInstallation([
      {
        kind: "host",
        serverId: "srv-host",
        endpoint: "vorteo.example.test/host",
        useTls: true,
      },
      {
        kind: "container",
        serverId: "srv-dev",
        endpoint: "vorteo.example.test/dev",
        useTls: true,
      },
    ]);

    expect(isImportableConversationHost({ serverId: "srv-host" }, installation)).toBe(true);
    expect(isImportableConversationHost({ serverId: "srv-dev" }, installation)).toBe(false);
    expect(isImportableConversationHost({ serverId: "srv-remote" }, installation)).toBe(true);

    const hosts = [
      { serverId: "srv-host", label: "Home Host" },
      { serverId: "srv-dev", label: "Dev container" },
    ];
    expect(filterImportableConversationHosts(hosts, installation)).toEqual([
      { serverId: "srv-host", label: "Home Host" },
    ]);
  });

  it("keeps multiple non-container hosts so multi-host labeling still applies", () => {
    const installation = makeInstallation([
      {
        kind: "host",
        serverId: "srv-host",
        endpoint: "vorteo.example.test/host",
        useTls: true,
      },
      {
        kind: "container",
        serverId: "srv-dev",
        endpoint: "vorteo.example.test/dev",
        useTls: true,
      },
    ]);

    const hosts = [
      { serverId: "srv-host", label: "Home Host" },
      { serverId: "srv-dev", label: "Dev container" },
      { serverId: "srv-other", label: "Other Host" },
    ];
    expect(filterImportableConversationHosts(hosts, installation)).toEqual([
      { serverId: "srv-host", label: "Home Host" },
      { serverId: "srv-other", label: "Other Host" },
    ]);
  });

  it("keeps all hosts when no execution installation descriptor is present", () => {
    const hosts = [{ serverId: "srv-a" }, { serverId: "srv-b" }];
    expect(filterImportableConversationHosts(hosts, null)).toEqual(hosts);
  });
});

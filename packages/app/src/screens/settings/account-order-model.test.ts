import { describe, expect, it } from "vitest";
import type { InstallationProvider } from "@getpaseo/protocol/installation-provider";
import { accountPlaces, familyAccountOrder, moveAccount, rankedOrder } from "./account-order-model";
import { groupInstallationProviders } from "./shared-providers-model";

function definition(
  id: string,
  providerType: string,
  label: string,
  order?: number,
): InstallationProvider {
  return {
    id,
    providerType,
    accountId: undefined,
    bindings: { host: id },
    policy: { label, ...(order === undefined ? {} : { order }) },
  };
}

const definitions: InstallationProvider[] = [
  definition("claude", "claude", "Personal", 0),
  definition("codex", "codex", "Codex", 1),
  definition("claude-spare", "claude", "Spare", 0),
  definition("claude-studio", "claude", "Studio", 0),
];

describe("account order model", () => {
  it("keeps the family rank and orders accounts within it by place", () => {
    expect(rankedOrder(2, 0)).toBe(2);
    expect(rankedOrder(2, 3)).toBe(2.03);
    // Places past 99 share the last place, so they never reach the next family's rank.
    expect(rankedOrder(2, 250)).toBeLessThan(3);
  });

  it("reads each account's place within its family in array order", () => {
    const places = accountPlaces(definitions);
    expect(places.get("claude")).toBe(0);
    expect(places.get("claude-spare")).toBe(1);
    expect(places.get("claude-studio")).toBe(2);
    expect(places.get("codex")).toBe(0);
  });

  it("moves an account within its family and leaves other families in place", () => {
    const moved = moveAccount(definitions, "claude", accountIdOf("Studio"), -1);
    expect(moved).not.toBeNull();
    expect(familyAccountOrder(moved!, "claude")).toEqual(["Personal", "Studio", "Spare"]);
    expect(moved!.map((entry) => entry.id)).toEqual([
      "claude",
      "codex",
      "claude-studio",
      "claude-spare",
    ]);
    expect(moved!.find((entry) => entry.id === "codex")?.policy.order).toBe(1);
    expect(moved!.find((entry) => entry.id === "claude-studio")?.policy.order).toBe(0.01);
    expect(moved!.find((entry) => entry.id === "claude-spare")?.policy.order).toBe(0.02);
  });

  it("refuses a move past either end of the family", () => {
    expect(moveAccount(definitions, "claude", accountIdOf("Personal"), -1)).toBeNull();
    expect(moveAccount(definitions, "claude", accountIdOf("Studio"), 1)).toBeNull();
  });
});

/** The family grouping names accounts by an id of its own; find it by label. */
function accountIdOf(label: string): string {
  const family = groupInstallationProviders(definitions, "active").find(
    (entry) => entry.id === "claude",
  );
  const account = family?.accounts.find((entry) => entry.name === label);
  if (!account) throw new Error(`no account ${label}`);
  return account.id;
}

describe("account order model with a model gateway in the family", () => {
  const gateway: InstallationProvider = {
    id: "managed/71fca551-79a4-4af9-b9e6-9ec7222f9e1d",
    providerType: "claude",
    accountSetup: {
      provider: "gateway",
      creationId: "71fca551-79a4-4af9-b9e6-9ec7222f9e1d",
      address: "https://gateway.example.test",
    } as InstallationProvider["accountSetup"],
    bindings: { host: "gateway-account-71fca551-79a4-4af9-b9e6-9ec7222f9e1d" },
    policy: { label: "Model gateway", order: 0 },
  };
  const withGateway = [definitions[0]!, gateway, definitions[2]!, definitions[3]!];

  it("leaves the gateway out of the family list and untouched by Move up and Move down", () => {
    // The gateway branch lists gateway accounts separately; they are never in a family's order.
    expect(familyAccountOrder(withGateway, "claude")).toEqual(["Personal", "Spare", "Studio"]);
    const family = groupInstallationProviders(withGateway, "active").find(
      (entry) => entry.id === "claude",
    );
    const spare = family?.accounts.find((entry) => entry.name === "Spare");
    const moved = moveAccount(withGateway, "claude", spare!.id, -1);
    expect(familyAccountOrder(moved!, "claude")).toEqual(["Spare", "Personal", "Studio"]);
    expect(moved!.find((entry) => entry.id === gateway.id)).toBe(gateway);
    expect(moved!.map((entry) => entry.id)).toEqual([
      "claude-spare",
      gateway.id,
      "claude",
      "claude-studio",
    ]);
  });
});

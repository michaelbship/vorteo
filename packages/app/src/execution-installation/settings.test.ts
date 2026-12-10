import { afterEach, expect, it, vi } from "vitest";

vi.mock("./owner-access", () => ({ useOwnerAccess: () => ({ status: "unlocked" }) }));
vi.mock("@/data/query", () => ({ useFetchQuery: () => ({}) }));
vi.mock("./policy", () => ({ readExecutionInstallation: () => null }));
vi.mock("./client", () => ({ OwnerAccessExpired: class OwnerAccessExpired extends Error {} }));

import { PrimaryConnectionUnavailableError } from "./primary-connection-error";
import { InstallationSettingsConflictError, requestInstallationSettings } from "./settings";

afterEach(() => vi.unstubAllGlobals());

function respond(status: number, body: unknown) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify(body), { status })),
  );
}

const update = { expectedRevision: 3, settings: { primaryConnection: { providerId: "gone" } } };

it("maps the server's stale primary connection refusal to the typed error", async () => {
  respond(400, {
    error: "That connection is no longer available.",
    reason: "primary-connection-unavailable",
  });
  const failure = await requestInstallationSettings(update).catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(PrimaryConnectionUnavailableError);
  expect((failure as Error).message).toBe("That connection is no longer available.");
});

it("keeps other refusals and conflicts distinct", async () => {
  respond(400, { error: "Shared settings reference an unknown environment or resource." });
  const refusal = await requestInstallationSettings(update).catch((error: unknown) => error);
  expect(refusal).not.toBeInstanceOf(PrimaryConnectionUnavailableError);
  expect((refusal as Error).message).toContain("unknown environment");
  respond(409, {});
  await expect(requestInstallationSettings(update)).rejects.toBeInstanceOf(
    InstallationSettingsConflictError,
  );
});

it("negotiates gateway definitions and only enables the gateway catalog when the coordinator echoes support", async () => {
  const empty = { version: 1, revision: 0, settings: null, sources: {} };
  const fetchSettings = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(empty))
    .mockResolvedValueOnce(Response.json(empty, { headers: { "X-Vorteo-Gateway-Accounts": "1" } }));
  vi.stubGlobal("fetch", fetchSettings);
  await expect(requestInstallationSettings()).resolves.toEqual(empty);
  await expect(requestInstallationSettings(update)).resolves.toEqual({
    ...empty,
    gatewayAccountsSupported: true,
  });
  expect(fetchSettings).toHaveBeenNthCalledWith(
    1,
    "/api/installation/owner/settings/read",
    expect.objectContaining({
      headers: expect.objectContaining({ "X-Vorteo-Gateway-Accounts": "1" }),
    }),
  );
  expect(fetchSettings).toHaveBeenNthCalledWith(
    2,
    "/api/installation/owner/settings",
    expect.objectContaining({
      headers: expect.objectContaining({ "X-Vorteo-Gateway-Accounts": "1" }),
    }),
  );
});

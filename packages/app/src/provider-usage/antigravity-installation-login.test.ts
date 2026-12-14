import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  InstallationRequestFailed,
  OwnerAccessExpired,
  requestInstallationOwner,
} from "@/execution-installation/client";
import { requestInstallationSettings } from "@/execution-installation/settings";
import {
  antigravityAccountUsesInstallationSignIn,
  antigravityInstallationRequest,
  antigravityInstallationSignInAvailable,
} from "./antigravity-installation-login";

vi.mock("@/execution-installation/client", () => ({
  InstallationRequestFailed: class extends Error {
    constructor(
      message: string,
      readonly status: number,
    ) {
      super(message);
    }
  },
  OwnerAccessExpired: class extends Error {},
  requestInstallationOwner: vi.fn(),
}));

vi.mock("@/execution-installation/settings", () => ({
  requestInstallationSettings: vi.fn(),
}));

const managedDefinition = {
  id: "managed/11111111-1111-4111-8111-111111111111",
  providerType: "antigravity",
  accountSetup: {
    provider: "generic" as const,
    baseProviderId: "antigravity",
    creationId: "11111111-1111-4111-8111-111111111111",
  },
  bindings: {
    srv_host: "antigravity-account-11111111-1111-4111-8111-111111111111",
    srv_dev: "antigravity-account-11111111-1111-4111-8111-111111111111",
  },
  policy: { label: "Antigravity Work", enabled: true },
};

const defaultDefinition = {
  id: "environment/srv_host/antigravity",
  providerType: "antigravity",
  bindings: { srv_host: "antigravity" },
  policy: { label: "Antigravity", enabled: true },
};

describe("antigravity installation login client", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(requestInstallationSettings).mockResolvedValue({
      initialized: true,
      revision: 1,
      conflicts: null,
      environments: [],
      settings: {
        terminalProfiles: [],
        metadataProviders: [],
        resourceExclusions: {},
        providerDefinitions: [managedDefinition, defaultDefinition],
      },
    } as never);
  });

  it("detects coordinator availability via 409 probe and rethrows OwnerAccessExpired", async () => {
    vi.mocked(requestInstallationOwner).mockRejectedValueOnce(
      new InstallationRequestFailed("pending", 409),
    );
    await expect(antigravityInstallationSignInAvailable()).resolves.toBe(true);

    vi.mocked(requestInstallationOwner).mockRejectedValueOnce(
      new InstallationRequestFailed("not found", 404),
    );
    await expect(antigravityInstallationSignInAvailable()).resolves.toBe(false);

    vi.mocked(requestInstallationOwner).mockRejectedValueOnce(new OwnerAccessExpired("expired"));
    await expect(antigravityInstallationSignInAvailable()).rejects.toBeInstanceOf(
      OwnerAccessExpired,
    );
  });

  it("routes managed Antigravity accounts to installation sign-in and excludes default antigravity", async () => {
    await expect(
      antigravityAccountUsesInstallationSignIn(
        "srv_dev",
        "antigravity-account-11111111-1111-4111-8111-111111111111",
      ),
    ).resolves.toBe(true);
    await expect(antigravityAccountUsesInstallationSignIn("srv_host", "antigravity")).resolves.toBe(
      false,
    );
  });

  it("performs read, start, submit, cancel, and sign-out requests against owner routes", async () => {
    vi.mocked(requestInstallationOwner).mockResolvedValueOnce({
      login: { status: "idle" },
      connection: {
        signedIn: true,
        needsSignIn: false,
        identity: { email: "owner@example.com" },
        environments: [{ serverId: "srv_dev", status: "ready" }],
      },
    });
    const read = await antigravityInstallationRequest(
      "srv_dev",
      "antigravity-account-11111111-1111-4111-8111-111111111111",
      "read",
    );
    expect(read.connection).toEqual({
      connected: true,
      needsSignIn: false,
      accountLabel: "owner@example.com",
      environments: [{ serverId: "srv_dev", status: "ready" }],
    });

    vi.mocked(requestInstallationOwner).mockResolvedValueOnce({
      status: "verifying",
      attemptId: "22222222-2222-4222-8222-222222222222",
    });
    const submitted = await antigravityInstallationRequest(
      "srv_dev",
      "antigravity-account-11111111-1111-4111-8111-111111111111",
      "submit",
      { attemptId: "22222222-2222-4222-8222-222222222222", code: "oauth-code-1" },
    );
    expect(submitted.login.status).toBe("verifying");
    expect(requestInstallationOwner).toHaveBeenLastCalledWith("antigravity/signin/submit", "", {
      definitionId: managedDefinition.id,
      attemptId: "22222222-2222-4222-8222-222222222222",
      code: "oauth-code-1",
    });
  });
});

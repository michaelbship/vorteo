import { randomUUID } from "node:crypto";
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readClaudeSetupFile, writeClaudeSetupFile } from "./claude-setup-file.js";
import {
  AntigravitySignInProjectionReceiptSchema,
  AntigravitySignInProjectionService,
} from "./antigravity-signin-delivery.js";
import {
  ANTIGRAVITY_SIGNIN_STATE_DIRECTORY,
  AntigravityCredentialReadError,
  antigravityTokenFilePath,
  isProjectedAntigravityHome,
  readAntigravityHostGrant,
  removeAntigravityTokenFile,
  writeAntigravityAccessProjection,
} from "./antigravity-signin-token-file.js";
import { HostProjectionRefusal } from "./host-owned-projection.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("Antigravity token file POSIX security invariants", () => {
  it("refuses symlinked .gemini, antigravity-cli, or antigravity-oauth-token without touching targets", async () => {
    const root = makeTempDir("vorteo-agy-posix-");
    const decoyDir = join(root, "decoy-gemini");
    mkdirSync(join(decoyDir, "antigravity-cli"), { recursive: true, mode: 0o700 });
    const decoyToken = join(decoyDir, "antigravity-cli", "antigravity-oauth-token");
    writeFileSync(decoyToken, JSON.stringify({ sentinel: "untouched" }), { mode: 0o600 });

    // 1. Symlinked .gemini
    const home1 = join(root, "home1");
    mkdirSync(home1, { mode: 0o700 });
    symlinkSync(decoyDir, join(home1, ".gemini"));
    await expect(
      writeAntigravityAccessProjection(home1, {
        accessToken: "synthetic-access-symlink-1",
        tokenType: "Bearer",
        expiresAt: Date.now() + 3_600_000,
        email: "owner@example.com",
      }),
    ).rejects.toThrow();
    await expect(readAntigravityHostGrant(home1)).rejects.toBeInstanceOf(
      AntigravityCredentialReadError,
    );
    await expect(removeAntigravityTokenFile(home1)).rejects.toThrow();
    expect(readFileSync(decoyToken, "utf8")).toContain("untouched");

    // 2. Symlinked .gemini/antigravity-cli
    const home2 = join(root, "home2");
    mkdirSync(join(home2, ".gemini"), { recursive: true, mode: 0o700 });
    chmodSync(join(home2, ".gemini"), 0o700);
    symlinkSync(join(decoyDir, "antigravity-cli"), join(home2, ".gemini", "antigravity-cli"));
    await expect(
      writeAntigravityAccessProjection(home2, {
        accessToken: "synthetic-access-symlink-2",
        tokenType: "Bearer",
        expiresAt: Date.now() + 3_600_000,
        email: "owner@example.com",
      }),
    ).rejects.toThrow();
    await expect(readAntigravityHostGrant(home2)).rejects.toBeInstanceOf(
      AntigravityCredentialReadError,
    );
    await expect(removeAntigravityTokenFile(home2)).rejects.toThrow();
    expect(readFileSync(decoyToken, "utf8")).toContain("untouched");

    // 3. Symlinked antigravity-oauth-token
    const home3 = join(root, "home3");
    mkdirSync(join(home3, ".gemini", "antigravity-cli"), { recursive: true, mode: 0o700 });
    chmodSync(join(home3, ".gemini"), 0o700);
    chmodSync(join(home3, ".gemini", "antigravity-cli"), 0o700);
    symlinkSync(decoyToken, antigravityTokenFilePath(home3));
    await expect(
      writeAntigravityAccessProjection(home3, {
        accessToken: "synthetic-access-symlink-3",
        tokenType: "Bearer",
        expiresAt: Date.now() + 3_600_000,
        email: "owner@example.com",
      }),
    ).rejects.toThrow();
    await expect(readAntigravityHostGrant(home3)).rejects.toBeInstanceOf(
      AntigravityCredentialReadError,
    );
    await expect(removeAntigravityTokenFile(home3)).rejects.toThrow();
    expect(readFileSync(decoyToken, "utf8")).toContain("untouched");
  });

  it("refuses group/world-writable token files and writes 0600 inside 0700 dirs", async () => {
    const home = makeTempDir("vorteo-agy-perms-");
    await writeAntigravityAccessProjection(home, {
      accessToken: "synthetic-access-atomic",
      tokenType: "Bearer",
      expiresAt: 1_700_003_600_000,
      email: "owner@example.com",
      authMethod: "consumer",
    });

    const tokenFile = antigravityTokenFilePath(home);
    expect(statSync(join(home, ".gemini")).mode & 0o777).toBe(0o700);
    expect(statSync(join(home, ".gemini", "antigravity-cli")).mode & 0o777).toBe(0o700);
    expect(statSync(tokenFile).mode & 0o777).toBe(0o600);
    expect(await isProjectedAntigravityHome(home)).toBe(true);

    // Group-writable file MUST be refused by reader (throwing AntigravityCredentialReadError) and writer
    chmodSync(tokenFile, 0o660);
    await expect(readAntigravityHostGrant(home)).rejects.toBeInstanceOf(
      AntigravityCredentialReadError,
    );
    await expect(
      writeAntigravityAccessProjection(home, {
        accessToken: "synthetic-access-second",
        tokenType: "Bearer",
        expiresAt: 1_700_007_200_000,
        email: "owner@example.com",
      }),
    ).rejects.toThrow();
  });

  it("throws AntigravityCredentialReadError on torn JSON and returns null on valid tokenless StoredToken", async () => {
    const home = makeTempDir("vorteo-agy-torn-");
    mkdirSync(join(home, ".gemini", "antigravity-cli"), { recursive: true, mode: 0o700 });
    chmodSync(join(home, ".gemini"), 0o700);
    chmodSync(join(home, ".gemini", "antigravity-cli"), 0o700);
    const tokenFile = antigravityTokenFilePath(home);

    // Absent file returns null
    expect(await readAntigravityHostGrant(home)).toBeNull();

    // Truncated in-place write MUST throw AntigravityCredentialReadError (never look like sign-out)
    writeFileSync(tokenFile, '{"token":{"access_token":"synthetic-truncated', { mode: 0o600 });
    await expect(readAntigravityHostGrant(home)).rejects.toBeInstanceOf(
      AntigravityCredentialReadError,
    );

    // Valid tokenless StoredToken (KeptOnSignOut) returns null
    writeFileSync(tokenFile, JSON.stringify({ token: null, auth_method: "consumer" }), {
      mode: 0o600,
    });
    expect(await readAntigravityHostGrant(home)).toBeNull();
  });

  it("refuses overwriting a local Dev sign-in (with or without access_token) and preserves it on withdrawal", async () => {
    const home = makeTempDir("vorteo-agy-local-conflict-");
    mkdirSync(join(home, ".gemini", "antigravity-cli"), { recursive: true, mode: 0o700 });
    chmodSync(join(home, ".gemini"), 0o700);
    chmodSync(join(home, ".gemini", "antigravity-cli"), 0o700);
    const tokenFile = antigravityTokenFilePath(home);
    const localPayload = {
      token: {
        access_token: "synthetic-access-local-dev",
        refresh_token: "synthetic-refresh-local-dev",
        token_type: "Bearer",
        expiry: new Date(Date.now() + 3_600_000).toISOString(),
      },
      auth_method: "consumer",
      id_token_email: "different@example.com",
    };
    writeFileSync(tokenFile, JSON.stringify(localPayload), { mode: 0o600 });

    // Local home with refresh_token is NOT a projected home
    expect(await isProjectedAntigravityHome(home)).toBe(false);

    // Mismatched projection MUST throw HostProjectionRefusal("existing_sign_in")
    let caught: unknown;
    try {
      await writeAntigravityAccessProjection(
        home,
        {
          accessToken: "synthetic-access-host",
          tokenType: "Bearer",
          expiresAt: Date.now() + 3_600_000,
          email: "owner@example.com",
        },
        "owner@example.com",
      );
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(HostProjectionRefusal);
    expect((caught as HostProjectionRefusal).reason).toBe("existing_sign_in");
    expect(readFileSync(tokenFile, "utf8")).toContain("synthetic-refresh-local-dev");

    // Withdrawal MUST leave local Dev sign-in untouched
    await writeAntigravityAccessProjection(home, null);
    expect(existsSync(tokenFile)).toBe(true);
    expect(readFileSync(tokenFile, "utf8")).toContain("synthetic-refresh-local-dev");

    // Local sign-in holding refresh_token WITHOUT access_token (and non-standard optional field)
    // MUST STILL trigger existing_sign_in refusal and survive withdrawal.
    writeFileSync(
      tokenFile,
      JSON.stringify({
        token: { refresh_token: "synthetic-refresh-no-access", expires_in: "bad-type" },
        id_token_email: "other@example.com",
      }),
      { mode: 0o600 },
    );
    let caughtNoAccess: unknown;
    try {
      await writeAntigravityAccessProjection(
        home,
        {
          accessToken: "synthetic-access-host",
          tokenType: "Bearer",
          expiresAt: Date.now() + 3_600_000,
          email: "owner@example.com",
        },
        "owner@example.com",
      );
    } catch (error) {
      caughtNoAccess = error;
    }
    expect(caughtNoAccess).toBeInstanceOf(HostProjectionRefusal);
    expect((caughtNoAccess as HostProjectionRefusal).reason).toBe("existing_sign_in");
    await writeAntigravityAccessProjection(home, null);
    expect(readFileSync(tokenFile, "utf8")).toContain("synthetic-refresh-no-access");
  });

  it("refuses hardlinked projection journal files (nlink > 1) and fences TOCTOU exclusion", async () => {
    const home = makeTempDir("vorteo-agy-toctou-");
    const journal = join(home, ANTIGRAVITY_SIGNIN_STATE_DIRECTORY, "projection.json");
    let excluded = false;
    const service = new AntigravitySignInProjectionService({
      authorize: async (delivery) => {
        if (delivery.access && excluded) throw new Error("excluded");
      },
      read: () => {
        const value = readClaudeSetupFile(journal);
        return value === null ? null : AntigravitySignInProjectionReceiptSchema.parse(value);
      },
      persist: (receipt) => writeClaudeSetupFile(journal, receipt),
      store: async (access, delivery) => {
        await writeAntigravityAccessProjection(
          home,
          access,
          delivery.expectedEmail ?? access?.email,
        );
        // Simulate Dev being excluded while verification is in flight
        excluded = true;
      },
    });

    await expect(
      service.apply({
        installationId: randomUUID(),
        serverId: "srv_dev",
        definitionId: "managed/toctou",
        providerId: `antigravity-account-${randomUUID()}`,
        policyRevision: 1,
        generation: 1,
        rotation: 1,
        access: {
          accessToken: "synthetic-access-toctou",
          tokenType: "Bearer",
          expiresAt: Date.now() + 3_600_000,
          email: "owner@example.com",
        },
      }),
    ).rejects.toThrow();

    const receipt = JSON.parse(readFileSync(journal, "utf8"));
    expect(receipt.phase).toBe("pending");
    expect(receipt.appliedDigest ?? null).toBeNull();

    // Hardlinked projection.json (nlink > 1) MUST be refused by readClaudeSetupFile
    const alias = join(home, "hardlink-journal.json");
    linkSync(journal, alias);
    expect(() => readClaudeSetupFile(journal)).toThrow();
  });

  it("refuses withdrawal when local token file is corrupt or half-written", async () => {
    const home = makeTempDir("ag-corrupt-withdraw-");
    const tokenDir = join(home, ".gemini", "antigravity-cli");
    mkdirSync(tokenDir, { recursive: true, mode: 0o700 });
    const tokenPath = join(tokenDir, "antigravity-oauth-token");
    writeFileSync(tokenPath, "{ truncated-local-signin", { mode: 0o600 });

    await expect(writeAntigravityAccessProjection(home, null)).rejects.toThrow();
    expect(readFileSync(tokenPath, "utf8")).toBe("{ truncated-local-signin");
  });
});

import {
  existsSync,
  readFileSync,
  mkdirSync,
  writeFileSync,
  openSync,
  fsyncSync,
  closeSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import { setInterval } from "node:timers/promises";
import path from "node:path";
import type { Logger } from "pino";
import { writePrivateFileAtomicSync } from "../../private-files.js";
import type { InstallationConfig } from "../config.js";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { ExecutionEnvironmentKind } from "@getpaseo/protocol/execution-installation";
import { z } from "zod";
import { ProfileLibrarySchema } from "@getpaseo/protocol/agent-profile";
import { connectInstallationDaemon, createInstallationRegistrationAdmission } from "../daemon.js";
import {
  InstallationProfiles,
  PendingProfileLibrarySchema,
  ProfileSharingStateSchema,
  type ProfileEnvironment,
} from "./service.js";

export function createInstallationProfiles(
  config: InstallationConfig,
  assertRegistrationReadiness?: (target: "host" | "container-daemon") => void,
  // The coordinator passes shared connections; see daemon-connections.ts.
  connect: (kind: ExecutionEnvironmentKind) => Promise<DaemonClient> = (kind) =>
    connectInstallationDaemon(config, kind),
): InstallationProfiles {
  const assertReady = createInstallationRegistrationAdmission(config, assertRegistrationReadiness);
  const directory = path.join(config.stateDir, "shared-profiles");
  const file = path.join(directory, "state.json");
  const libraryFile = path.join(directory, "library.json");
  // A list save in flight: promoted to library.json only once state.json holds its groups.
  const pendingLibraryFile = path.join(directory, "library.pending.json");
  const environments: ProfileEnvironment[] = config.public.environments.map((environment) => {
    const target: ProfileEnvironment = {
      serverId: environment.serverId,
      kind: environment.kind,
      workerAccounts: false,
      uncappedManagedWorkers: false,
      async read() {
        target.readyProviders = [];
        target.workerAccounts = false;
        target.workerTeams = false;
        target.uncappedManagedWorkers = false;
        assertReady(environment.kind === "host" ? "host" : "container-daemon");
        const client = await connect(environment.kind);
        try {
          if (client.getLastServerInfoMessage()?.features?.installationProfileAuthority !== true)
            throw new Error("Update the daemon to preserve shared profile identities");
          target.workerTeams = client.getLastServerInfoMessage()?.features?.workerTeams === true;
          target.workerAccounts =
            client.getLastServerInfoMessage()?.features?.explicitWorkerAccounts === true;
          target.uncappedManagedWorkers =
            client.getLastServerInfoMessage()?.features?.uncappedManagedWorkers === true;
          assertReady(environment.kind === "host" ? "host" : "container-daemon");
          const daemonConfig = (await client.getDaemonConfig()).config;
          // Catalog discovery can retry on the next poll without blocking existing
          // profile synchronization when a provider probe is temporarily unavailable.
          const snapshot = await client.getProvidersSnapshot().catch(() => null);
          if (snapshot) {
            target.readyProviders = snapshot.entries
              .filter((entry) => entry.enabled && entry.status === "ready")
              .map((entry) => entry.provider);
          }
          return daemonConfig;
        } finally {
          await client.close();
        }
      },
      async patch(patch) {
        assertReady(environment.kind === "host" ? "host" : "container-daemon");
        const client = await connect(environment.kind);
        try {
          const groups = Object.values(patch.sharedProviderPreferences?.providers ?? {});
          if (
            groups.some((group) =>
              [group.defaults, ...group.workflows].some(
                (profile) => profile.uncappedWorkers === true,
              ),
            ) &&
            client.getLastServerInfoMessage()?.features?.uncappedManagedWorkers !== true
          ) {
            throw new Error("Update this daemon before projecting uncapped worker profiles.");
          }
          assertReady(environment.kind === "host" ? "host" : "container-daemon");
          return (await client.patchDaemonConfig(patch)).config;
        } finally {
          await client.close();
        }
      },
    };
    return target;
  });
  return new InstallationProfiles(
    {
      read: () =>
        existsSync(file)
          ? ProfileSharingStateSchema.parse(JSON.parse(readFileSync(file, "utf8")))
          : null,
      write(state) {
        writePrivateFileAtomicSync(file, JSON.stringify(state, null, 2));
        syncReceipt(file);
      },
      readLibrary() {
        if (!existsSync(libraryFile)) return null;
        try {
          return ProfileLibrarySchema.parse(JSON.parse(readFileSync(libraryFile, "utf8")));
        } catch (error) {
          throw new Error(`${libraryFile}: ${unreadableCause(error)}`, { cause: error });
        }
      },
      writeLibrary(library) {
        writePrivateFileAtomicSync(libraryFile, JSON.stringify(library, null, 2));
        syncReceipt(libraryFile);
      },
      readPendingLibrary() {
        if (!existsSync(pendingLibraryFile)) return null;
        // A cleared or unreadable pending save never happened; the committed list stays.
        let raw: unknown = null;
        try {
          raw = JSON.parse(readFileSync(pendingLibraryFile, "utf8"));
        } catch {
          return null;
        }
        const parsed = PendingProfileLibrarySchema.safeParse(raw);
        return parsed.success ? parsed.data : null;
      },
      writePendingLibrary(pending) {
        writePrivateFileAtomicSync(pendingLibraryFile, JSON.stringify(pending, null, 2));
        syncReceipt(pendingLibraryFile);
      },
      clearPendingLibrary() {
        // Cleared rather than removed: an empty marker reads as no save in flight.
        if (existsSync(pendingLibraryFile)) writePrivateFileAtomicSync(pendingLibraryFile, "null");
      },
      writeMigrationIssues(record) {
        const records = path.join(directory, "migration-issues");
        mkdirSync(records, { recursive: true, mode: 0o700 });
        const name = `${record.createdAt.replaceAll(":", "-")}-${randomUUID()}.json`;
        const receipt = path.join(records, name);
        writeFileSync(receipt, JSON.stringify(record, null, 2), { mode: 0o600, flag: "wx" });
        syncReceipt(receipt);
      },
      backup(configs) {
        const backups = path.join(directory, "backups");
        mkdirSync(backups, { recursive: true, mode: 0o700 });
        const receipt = path.join(backups, `${randomUUID()}.json`);
        writeFileSync(receipt, JSON.stringify(configs, null, 2), { mode: 0o600, flag: "wx" });
        syncReceipt(receipt);
      },
    },
    environments,
    config.public.installationId,
  );
}

/** What made the stored list unreadable, in one line and without its contents. */
function unreadableCause(error: unknown): string {
  if (error instanceof SyntaxError) return "it is not complete JSON";
  if (error instanceof z.ZodError) {
    const [issue] = error.issues;
    const where = issue?.path.join(".") || "the file";
    return `this version cannot read it (${where}: ${issue?.message ?? "unexpected content"})`;
  }
  return error instanceof Error ? error.message : String(error);
}

export function startProfileSynchronization(
  profiles: InstallationProfiles,
  logger: Logger,
): () => void {
  let running = false;
  const announce = () => {
    for (const notice of profiles.takeNotices()) logger.warn(notice);
  };
  async function synchronize() {
    if (running) return;
    running = true;
    try {
      await profiles.synchronize();
    } catch {
      logger.warn(
        "Shared profiles are waiting for every environment to become available and support shared provider preferences",
      );
    } finally {
      running = false;
      announce();
    }
  }
  announce();
  const controller = new AbortController();
  async function poll() {
    try {
      for await (const _tick of setInterval(5000, undefined, {
        signal: controller.signal,
        ref: false,
      })) {
        void synchronize();
      }
    } catch (error) {
      if (!controller.signal.aborted) throw error;
    }
  }
  void poll();
  void synchronize();
  return () => controller.abort();
}

function syncReceipt(file: string): void {
  for (const target of [file, path.dirname(file)]) {
    const fd = openSync(target, "r");
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  }
}

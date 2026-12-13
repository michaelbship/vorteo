import { validateProviderAccountSetup } from "./providers.js";
import {
  ACCOUNT_ORDER_MOVES_SETTINGS_FILE,
  holdsAccountOrderMoves,
  mergeAccountOrderMoves,
  parseHeldAccountOrderMoves,
  splitAccountOrderMoves,
  withoutAccountOrderMoves,
} from "./account-order-moves-file.js";
import {
  PAID_USAGE_SETTINGS_FILE,
  holdsPaidUsage,
  LATCHED_PAID_USAGE,
  mergePaidUsage,
  onlyLatchedPaidUsage,
  parseHeldPaidUsage,
  splitPaidUsage,
  withoutPaidUsage,
} from "./paid-usage-file.js";
import type { InstallationProvider } from "@getpaseo/protocol/installation-provider";
import { InstallationSkillPackages } from "./skill-packages.js";
import {
  createGatewayDefinitionsStore,
  GATEWAY_DEFINITIONS_FILE,
  mergeGatewayDefinitions,
  splitGatewayDefinitions,
} from "./gateway-definitions-file.js";
import {
  collectInstallationSkills,
  installationSkillsSettled,
  projectInstallationSkills,
} from "./skill-catalog.js";
import type { InstallationSkill } from "@getpaseo/protocol/skill-library";
import type {
  PluginSourceResolutionInput,
  ResolvedPluginSource,
} from "@getpaseo/protocol/plugin-installation";
import { projectInstallationPlugins } from "./plugins.js";
import type { InstallationPlugin } from "@getpaseo/protocol/plugin-installation";
import { randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  openSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { setInterval } from "node:timers/promises";
import type { Logger } from "pino";
import type { AgentSkillSelection, MutableDaemonConfigPatch } from "@getpaseo/protocol/messages";
import { InstallationSettingsSnapshotSchema } from "@getpaseo/protocol/installation-settings";
import { ensurePrivateDirectory, writePrivateFileAtomicSync } from "../../private-files.js";
import type { InstallationConfig } from "../config.js";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { ExecutionEnvironmentKind } from "@getpaseo/protocol/execution-installation";
import { connectInstallationDaemon, createInstallationRegistrationAdmission } from "../daemon.js";
import { nativeHostInstallationInstructions } from "./instructions.js";
import { classifyProviders, usableProviders } from "../../system-project/launch-selection.js";
import {
  InstallationSettingsService,
  SettingsBackupSchema,
  type SettingsJournal,
} from "./service.js";

function syncFileAndDirectory(file: string): void {
  for (const target of [file, path.dirname(file)]) {
    const descriptor = openSync(target, "r");
    try {
      fsyncSync(descriptor);
    } finally {
      closeSync(descriptor);
    }
  }
}

/** The gateway definitions file beside `state.json`; see gateway-definitions-file.ts. */
export function gatewayDefinitionsStore(directory: string, warn?: (message: string) => void) {
  const file = path.join(directory, GATEWAY_DEFINITIONS_FILE);
  return createGatewayDefinitionsStore(
    {
      read: () => (existsSync(file) ? readFileSync(file, "utf8") : null),
      write(text) {
        writePrivateFileAtomicSync(file, text);
        syncFileAndDirectory(file);
      },
      moveAside() {
        // One marker name; a second incident while the first copy is still there keeps both.
        const marker = `${file}.unreadable`;
        const target = existsSync(marker)
          ? `${marker}-${new Date().toISOString().replaceAll(":", "-")}`
          : marker;
        renameSync(file, target);
        syncFileAndDirectory(target);
        return target;
      },
      movedAside: () => existsSync(`${file}.unreadable`),
    },
    warn,
  );
}

/** directory belongs to the protected installation, outside guest writable mounts. */
export function createSettingsJournal(
  directory: string,
  warn?: (message: string) => void,
): SettingsJournal {
  ensurePrivateDirectory(directory);
  syncFileAndDirectory(directory);
  const file = path.join(directory, "state.json");
  const movesFile = path.join(directory, ACCOUNT_ORDER_MOVES_SETTINGS_FILE);
  const paidUsageFile = path.join(directory, PAID_USAGE_SETTINGS_FILE);
  // An unreadable paid-usage.json latches Wait for this coordinator's life: it is never read as
  // the default (which lets OpenAI accounts spend credits), and never rewritten until the owner
  // saves a choice, when it is first moved aside and kept.
  // KNOWN-LIMITATION(paid-usage-unreadable-latch): while the file is unreadable the app shows Wait,
  // not the owner's lost choice, and an owner who saves Wait itself leaves the damaged file in
  // place (it still reads as Wait after a restart); accepted because Wait spends nothing and the
  // file is kept for recovery; to close: show the owner that the stored choice could not be read.
  let paidUsageLatched = false;
  const readPaid = () => {
    if (paidUsageLatched) return LATCHED_PAID_USAGE;
    const paid = parseHeldPaidUsage(
      existsSync(paidUsageFile) ? readFileSync(paidUsageFile, "utf8") : null,
    );
    if (paid !== "unreadable") return paid;
    paidUsageLatched = true;
    (warn ?? ((message: string) => process.stderr.write(`${message}\n`)))(
      `${paidUsageFile} could not be read. "When a plan runs out" is treated as Wait, so no account goes past its plan by itself, and the file is left as it is until the owner chooses again in Settings › Accounts.`,
    );
    return LATCHED_PAID_USAGE;
  };
  const gateways = gatewayDefinitionsStore(directory, warn);
  const packages = new InstallationSkillPackages(path.join(directory, "skill-packages"));
  return {
    validateSkillCatalog(definitions) {
      for (const definition of definitions) packages.read(definition);
    },
    read() {
      if (!existsSync(file)) return null;
      const text = readFileSync(file, "utf8");
      const stored = InstallationSettingsSnapshotSchema.parse(JSON.parse(text));
      // Gateways first: their entry is keyed to the exact state.json text, which holds neither
      // the gateways nor the account order setting.
      const withGateways = mergeGatewayDefinitions(
        stored,
        gateways.entryFor(text, stored.revision),
      );
      const held = parseHeldAccountOrderMoves(
        existsSync(movesFile) ? readFileSync(movesFile, "utf8") : null,
      );
      return mergePaidUsage(mergeAccountOrderMoves(withGateways, held), readPaid());
    },
    gatewaysUnavailable: () => gateways.unavailable(),
    write(snapshot) {
      const validated = InstallationSettingsSnapshotSchema.parse(snapshot);
      // Take the account order setting out first, then the gateways, so the gateway entry is
      // keyed to the final state.json text, which holds neither (each in its own file).
      const { state: withoutPaid, held: paid } = splitPaidUsage(validated);
      const { state: withoutMoves, held } = splitAccountOrderMoves(withoutPaid);
      const { state, entry } = splitGatewayDefinitions(withoutMoves);
      const text = JSON.stringify(state, null, 2);
      const commit = gateways.prepare(
        entry,
        text,
        existsSync(file) ? readFileSync(file, "utf8") : null,
      );
      // The setting is written before state.json, so state.json never names a value the file
      // lacks. Installations that never set it get no file; a cleared value is written as cleared.
      if (holdsAccountOrderMoves(held) || existsSync(movesFile)) {
        writePrivateFileAtomicSync(movesFile, JSON.stringify(held, null, 2));
        syncFileAndDirectory(movesFile);
      }
      // "When a plan runs out" the same way, in its own file. While an unreadable file is latched,
      // a write that only carries the latched Wait leaves it untouched; the owner's own choice
      // first moves it aside, kept for recovery, never deleted.
      if (paidUsageLatched && onlyLatchedPaidUsage(paid)) {
        // Kept as it is.
      } else if (holdsPaidUsage(paid) || existsSync(paidUsageFile)) {
        if (paidUsageLatched && existsSync(paidUsageFile))
          renameSync(paidUsageFile, `${paidUsageFile}.unreadable-${Date.now()}`);
        paidUsageLatched = false;
        writePrivateFileAtomicSync(paidUsageFile, JSON.stringify(paid, null, 2));
        syncFileAndDirectory(paidUsageFile);
      }
      writePrivateFileAtomicSync(file, text);
      syncFileAndDirectory(file);
      commit?.();
    },
    backup(backup) {
      // KNOWN-LIMITATION(account-order-moves-backups): backups drop the "Move in order" setting
      // so an older coordinator can always read them; accepted because the live value is kept in
      // its own file and the backups exist to recover policy differences; to close: keep a copy
      // beside each backup.
      // KNOWN-LIMITATION(paid-usage-backups): the same for "When a plan runs out"; accepted for
      // the same reason; to close: keep a copy beside each backup.
      const validated = SettingsBackupSchema.parse(
        withoutPaidUsage(withoutAccountOrderMoves(backup)),
      );
      const backups = path.join(directory, "backups");
      ensurePrivateDirectory(backups);
      const receipt = path.join(backups, `${randomUUID()}.json`);
      writeFileSync(receipt, JSON.stringify(validated, null, 2), {
        mode: 0o600,
        flag: "wx",
      });
      syncFileAndDirectory(receipt);
    },
  };
}

const ACCOUNT_CREATION_CAPABILITY = {
  codex: "codexAccountCreation",
  claude: "claudeAccountCreation",
  gateway: "installationGatewayAccounts",
  generic: "genericAccountCreation",
} as const;

async function prepareProviderAccountDefinition(
  client: DaemonClient,
  serverId: string,
  definition: InstallationProvider,
  assertCurrent: () => void,
): Promise<void> {
  validateProviderAccountSetup(definition);
  const setup = definition.accountSetup;
  if (!setup || !Object.hasOwn(definition.bindings, serverId)) return;
  const features = client.getLastServerInfoMessage()?.features;
  // An older daemon never receives gateway definitions (see the projection filter
  // below), so its binding waits for an update instead of holding back every other
  // shared setting for this environment.
  if (setup.provider === "gateway" && features?.installationGatewayAccounts !== true) return;
  if (
    features?.installationSettingsAuthority !== true ||
    features[ACCOUNT_CREATION_CAPABILITY[setup.provider]] !== true ||
    (setup.signIn === "full" && features.claudeFullSignIn !== true)
  )
    throw new Error("Update the daemon before creating shared account bindings.");
  const name =
    definition.policy.label ??
    (setup.provider === "generic" ? setup.baseProviderId : setup.provider);
  assertCurrent();
  if (setup.provider === "gateway")
    await client.createGatewayAccount({
      creationId: setup.creationId,
      name,
      address: setup.address,
      ...(setup.plainHttp ? { plainHttp: true } : {}),
    });
  else if (setup.provider === "codex") await client.createCodexAccount(setup.creationId, name);
  else if (setup.provider === "generic")
    await client.createProviderAccount(setup.baseProviderId, setup.creationId, name, setup.options);
  // A setup-token binding whose definition was upgraded switches to full sign-in in place.
  else if (setup.signIn === "full" && features.claudeSignInUpgrade === true)
    await client.upgradeClaudeAccount(setup.creationId, name);
  else await client.createClaudeAccount(setup.creationId, name, setup.signIn);
}

export function createInstallationSettings(
  config: InstallationConfig,
  assertRegistrationReadiness?: (target: "host" | "container-daemon") => void,
  // The coordinator passes shared connections; see daemon-connections.ts.
  connect: (kind: ExecutionEnvironmentKind) => Promise<DaemonClient> = (kind) =>
    connectInstallationDaemon(config, kind),
  warn?: (message: string) => void,
): InstallationSettingsService {
  const assertReady = createInstallationRegistrationAdmission(config, assertRegistrationReadiness);
  const journal = createSettingsJournal(path.join(config.stateDir, "shared-settings"), warn);
  const packages = new InstallationSkillPackages(
    path.join(config.stateDir, "shared-settings/skill-packages"),
  );
  const environments = config.public.environments.map((environment) => ({
    serverId: environment.serverId,
    kind: environment.kind,
    installationInstructions:
      environment.kind === "host" ? installationHostInstructions(config) : "",
    async read() {
      assertReady(environment.kind === "host" ? "host" : "container-daemon");
      const client = await connect(environment.kind);
      try {
        const assertCurrent = () =>
          assertReady(environment.kind === "host" ? "host" : "container-daemon");
        assertCurrent();
        if (
          client.getLastServerInfoMessage()?.features?.installationSettingsAuthority !== true ||
          client.getLastServerInfoMessage()?.features?.skillSelectionPreview !== true ||
          client.getLastServerInfoMessage()?.features?.skillPackageTransfer !== true ||
          client.getLastServerInfoMessage()?.features?.pluginPinnedInstallation !== true
        )
          throw new Error("Update the daemon before sharing installation settings.");
        return (await client.getDaemonConfig()).config;
      } finally {
        await client.close();
      }
    },
    async prepareProviderAccounts(definitions: readonly InstallationProvider[]) {
      assertReady(environment.kind === "host" ? "host" : "container-daemon");
      const client = await connect(environment.kind);
      try {
        const assertCurrent = () =>
          assertReady(environment.kind === "host" ? "host" : "container-daemon");
        assertCurrent();
        for (const definition of definitions) {
          await prepareProviderAccountDefinition(
            client,
            environment.serverId,
            definition,
            assertCurrent,
          );
        }
      } finally {
        await client.close();
      }
    },
    async readSkillCatalog() {
      assertReady(environment.kind === "host" ? "host" : "container-daemon");
      const client = await connect(environment.kind);
      try {
        const assertCurrent = () =>
          assertReady(environment.kind === "host" ? "host" : "container-daemon");
        assertCurrent();
        return await collectInstallationSkills(client, packages);
      } finally {
        await client.close();
      }
    },
    async skillCatalogSettled(definitions: readonly InstallationSkill[]) {
      assertReady(environment.kind === "host" ? "host" : "container-daemon");
      const client = await connect(environment.kind);
      try {
        const assertCurrent = () =>
          assertReady(environment.kind === "host" ? "host" : "container-daemon");
        assertCurrent();
        return await installationSkillsSettled(client, definitions);
      } finally {
        await client.close();
      }
    },
    async projectSkillCatalog(definitions: readonly InstallationSkill[]) {
      assertReady(environment.kind === "host" ? "host" : "container-daemon");
      const client = await connect(environment.kind);
      try {
        const assertCurrent = () =>
          assertReady(environment.kind === "host" ? "host" : "container-daemon");
        assertCurrent();
        await projectInstallationSkills(
          {
            readSkillLibrary: (request) => client.readSkillLibrary(request),
            changeSkillLibrary(request) {
              assertCurrent();
              return client.changeSkillLibrary(request);
            },
          },
          definitions,
          packages,
        );
      } finally {
        await client.close();
      }
    },
    async supportsGatewayAccounts() {
      assertReady(environment.kind === "host" ? "host" : "container-daemon");
      const client = await connect(environment.kind);
      try {
        const features = client.getLastServerInfoMessage()?.features;
        return (
          features?.installationSettingsAuthority === true &&
          features.installationGatewayAccounts === true &&
          features.gatewayAccountCreation === true &&
          features.gatewayKeyDelivery === true
        );
      } finally {
        await client.close();
      }
    },
    async readPlugins() {
      assertReady(environment.kind === "host" ? "host" : "container-daemon");
      const client = await connect(environment.kind);
      try {
        const assertCurrent = () =>
          assertReady(environment.kind === "host" ? "host" : "container-daemon");
        assertCurrent();
        return await client.listPlugins();
      } finally {
        await client.close();
      }
    },
    async projectPlugins(
      definitions: readonly InstallationPlugin[],
      excludedIds: readonly string[],
    ) {
      assertReady(environment.kind === "host" ? "host" : "container-daemon");
      const client = await connect(environment.kind);
      try {
        const assertCurrent = () =>
          assertReady(environment.kind === "host" ? "host" : "container-daemon");
        assertCurrent();
        await projectInstallationPlugins(
          {
            listPlugins: () => client.listPlugins(),
            previewPluginUpdates: (input) => client.previewPluginUpdates(input),
            installResolvedPluginSource(input) {
              assertCurrent();
              return client.installResolvedPluginSource(input);
            },
            applyPluginUpdates(proposals) {
              assertCurrent();
              return client.applyPluginUpdates(proposals);
            },
            enablePlugin(id) {
              assertCurrent();
              return client.enablePlugin(id);
            },
            disablePlugin(id) {
              assertCurrent();
              return client.disablePlugin(id);
            },
          },
          definitions,
          excludedIds,
        );
      } finally {
        await client.close();
      }
    },
    async previewSkills(selection: AgentSkillSelection) {
      assertReady(environment.kind === "host" ? "host" : "container-daemon");
      const client = await connect(environment.kind);
      try {
        const assertCurrent = () =>
          assertReady(environment.kind === "host" ? "host" : "container-daemon");
        assertCurrent();
        return await client.previewAgentSkillsSelection(selection);
      } finally {
        await client.close();
      }
    },
    async readProviderReadiness() {
      assertReady(environment.kind === "host" ? "host" : "container-daemon");
      const client = await connect(environment.kind);
      try {
        const [snapshot, usage, daemon] = await Promise.all([
          client.getProvidersSnapshot(),
          client.listProviderUsage(),
          client.getDaemonConfig(),
        ]);
        const ready = snapshot.entries.filter((entry) => entry.enabled && entry.status === "ready");
        const { failing, unconfirmed } = classifyProviders(ready, usage.providers);
        const loading = snapshot.entries
          .filter((entry) => entry.enabled && entry.status === "loading")
          .map((entry) => entry.provider);
        return {
          usable: usableProviders(ready, usage.providers, daemon.config),
          pending: [...loading, ...failing],
          unconfirmed,
          automatic:
            client.getLastServerInfoMessage()?.features?.primaryConnectionAutomatic === true,
        };
      } finally {
        await client.close();
      }
    },
    async patch(patch: MutableDaemonConfigPatch, confirmedSkillRemovals: readonly string[] = []) {
      assertReady(environment.kind === "host" ? "host" : "container-daemon");
      const client = await connect(environment.kind);
      try {
        const assertCurrent = () =>
          assertReady(environment.kind === "host" ? "host" : "container-daemon");
        assertCurrent();
        if (patch.skills?.selection) {
          const result = await client.saveAgentSkillsSelection(
            patch.skills.selection,
            confirmedSkillRemovals,
          );
          if (result.confirmationRequired || result.ops.length)
            throw new Error("Skill selection still needs review or reconciliation.");
        }
        assertCurrent();
        const projection = patch.installationProviderPolicy;
        if (
          projection &&
          client.getLastServerInfoMessage()?.features?.installationGatewayAccounts !== true
        ) {
          patch = {
            ...patch,
            installationProviderPolicy: {
              ...projection,
              definitions: projection.definitions.filter(
                (provider) => provider.accountSetup?.provider !== "gateway",
              ),
            },
          };
        }
        return (await client.patchDaemonConfig(patch)).config;
      } finally {
        await client.close();
      }
    },
  }));
  return new InstallationSettingsService(journal, environments);
}

export function installationHostInstructions(
  config: Pick<InstallationConfig, "ownerPasswordFile" | "stateDir">,
): string {
  const root =
    config.ownerPasswordFile === undefined
      ? path.dirname(path.dirname(config.stateDir))
      : path.dirname(config.ownerPasswordFile);
  return nativeHostInstallationInstructions(
    path.join(root, "skills/installation-maintenance/SKILL.md"),
  );
}

export function startSettingsReconciliation(
  settings: InstallationSettingsService,
  logger: Logger,
): () => void {
  const controller = new AbortController();
  let running = false;
  async function reconcile() {
    if (running) return;
    running = true;
    try {
      await settings.reconcile({ background: true });
    } catch {
      // Port errors are reflected in sources. Journal failures must not leak config values.
      logger.warn("Shared settings reconciliation could not persist installation state");
    } finally {
      running = false;
    }
  }
  async function poll() {
    try {
      for await (const _tick of setInterval(5000, undefined, {
        signal: controller.signal,
        ref: false,
      })) {
        await reconcile();
      }
    } catch (error) {
      if (!controller.signal.aborted) throw error;
    }
  }
  void reconcile();
  void poll();
  return () => controller.abort();
}

export type InstallationPluginSourceResolver = (
  input: PluginSourceResolutionInput,
) => Promise<ResolvedPluginSource>;

/** Resolve owner-selected code on the trusted Host, without building or installing it. */
export async function resolveInstallationPluginSource(
  config: InstallationConfig,
  input: PluginSourceResolutionInput,
): Promise<ResolvedPluginSource> {
  const client = await connectInstallationDaemon(config, "host");
  try {
    return await client.resolvePluginSource(input);
  } finally {
    await client.close();
  }
}

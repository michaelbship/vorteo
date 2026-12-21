import { createRequire } from "node:module";
import { createElement, Fragment, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { SettingsSwitchProps } from "@getpaseo/plugin/client/ui";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, rm, stat, writeFile } from "node:fs/promises";
import { realpathSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, expect, test, vi } from "vitest";
import { hashDaemonPassword } from "../../auth.js";
import { createLeanGitHubClient } from "../../factory/lean/github-client.js";
import { compilePlugin } from "../compiler.js";
import { readPluginManifest } from "../manifest.js";
import { DaemonClient } from "../../test-utils/daemon-client.js";
import { createTestPaseoDaemon } from "../../test-utils/paseo-daemon.js";
import { BuiltinPluginLoader, builtinPlugins, resolveBuiltinPluginsRoot } from "./index.js";
import { ProjectFactoryStateSchema } from "../../../../../../plugins/factory/shared/project.js";
const TMP_ROOT = realpathSync(os.tmpdir());
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function fixture(root: string, id: string, client = false): Promise<string> {
  const directory = path.join(root, id);
  await mkdir(directory, { recursive: true });
  await writeFile(
    path.join(directory, "paseo-plugin.json"),
    JSON.stringify({ id, requirements: { paseo: ">=0.9.2" } }),
  );
  await writeFile(
    path.join(directory, "index.server.ts"),
    "export default function contribute() { return () => {}; }",
  );
  if (client) {
    await writeFile(
      path.join(directory, "index.client.tsx"),
      "export default function contribute() { const marker = 'builtin-client-marker'; void marker; return () => {}; }",
    );
  }
  return directory;
}

test("listed built-ins resolve to matching manifests and compile", async () => {
  const root = resolveBuiltinPluginsRoot();
  for (const id of builtinPlugins) {
    const directory = path.join(root, id);
    expect((await readPluginManifest(directory)).id).toBe(id);
    const findEntry = async (names: string[]) => {
      for (const name of names) {
        const entry = path.join(directory, name);
        if ((await stat(entry).catch(() => null))?.isFile()) return entry;
      }
      return null;
    };
    const bundles = await compilePlugin({
      server: await findEntry(["index.server.ts", "index.server.tsx"]),
      client: await findEntry(["index.client.ts", "index.client.tsx"]),
    });
    expect(bundles.serverBundle).toBeTruthy();
  }
});

test("Grok contributes a settings screen that saves the switch against the host revision", async () => {
  const client = path.join(resolveBuiltinPluginsRoot(), "grok-provider", "index.client.tsx");
  const { clientBundle } = await compilePlugin({ client, server: null });
  if (!clientBundle) throw new Error("Missing Grok client bundle");
  const save = vi.fn(async () => true);
  const switches: SettingsSwitchProps[] = [];
  const ui = {
    SettingsSection: Fragment,
    SettingsCard: Fragment,
    SettingsSwitch(props: SettingsSwitchProps) {
      switches.push(props);
      return null;
    },
    SettingsSelect: () => null,
    SettingsInput: () => null,
  };
  const host = {
    useSettings({ id }: { id: string }) {
      expect(id).toBe("x_search");
      return {
        status: "ready",
        revision: "r1",
        values: { enabled: true, includeWeb: false, timeoutMs: 45000, cacheTtlSeconds: 90 },
        saving: false,
        save,
      };
    },
  };
  const requireModule = createRequire(import.meta.url);
  const entry = globalThis.eval(clientBundle)((name: string) => {
    if (name === "@getpaseo/plugin/client/ui") return ui;
    if (name === "@getpaseo/plugin/client") return host;
    return requireModule(name);
  });
  const screens = new Map<string, ComponentType>();
  const cleanup = entry.default({
    addSettingsScreen({ id, Component }: { id: string; Component: ComponentType }) {
      screens.set(id, Component);
      return () => screens.delete(id);
    },
  });
  const Screen = screens.get("x-search");
  if (!Screen) throw new Error("Missing Grok settings screen");
  renderToStaticMarkup(createElement(Screen));
  const enabled = switches.find((control) => control.value);
  expect(enabled?.disabled).toBe(false);
  enabled?.onValueChange(false);
  expect(save).toHaveBeenCalledWith(
    expect.objectContaining({ enabled: false, cacheTtlSeconds: 90 }),
    "r1",
  );
  cleanup();
  expect(screens.size).toBe(0);
});

test("listed client bundle is published while plugins are disabled; unlisted directory is inert", async () => {
  const root = await mkdtemp(path.join(TMP_ROOT, "paseo-builtin-fixture-"));
  roots.push(root);
  await fixture(root, "listed", true);
  await fixture(root, "unlisted", true);
  const daemon = await createTestPaseoDaemon({
    daemonVersion: "0.9.2",
    pluginsEnabled: false,
    builtinPlugins: new BuiltinPluginLoader(root, ["listed"]),
  });
  const client = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws`, appVersion: "0.9.2" });
  try {
    await client.connect();
    expect(await client.listPlugins()).toEqual([]);
    const catalog = await client.getPluginCatalog();
    expect(catalog.map(({ id }) => id)).toEqual(["listed"]);
    expect(catalog[0]?.clientBundle).toContain("builtin-client-marker");
  } finally {
    await client.close();
    await daemon.close();
  }
}, 60_000);

test("a repeated catalog fetch leaves out the client bundle the client already holds", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "paseo-builtin-catalog-cache-"));
  roots.push(root);
  const directory = await fixture(root, "large", true);
  // About the size of a real plugin client bundle.
  await writeFile(
    path.join(directory, "index.client.tsx"),
    `const payload = ${JSON.stringify("x".repeat(1_000_000))};
export default function contribute() { void payload; return () => {}; }`,
  );
  const daemon = await createTestPaseoDaemon({
    daemonVersion: "0.9.2",
    pluginsEnabled: false,
    builtinPlugins: new BuiltinPluginLoader(root, ["large"]),
  });
  const client = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws`, appVersion: "0.9.2" });
  const responseBytes: number[] = [];
  const unsubscribe = client.subscribeRawMessages((message) => {
    if (message.type === "plugin.catalog.get.response") {
      responseBytes.push(JSON.stringify(message).length);
    }
  });
  try {
    await client.connect();
    const first = await client.getPluginCatalog();
    const second = await client.getPluginCatalog();

    expect(second).toEqual(first);
    expect(second[0]?.clientBundle).toContain("x".repeat(1_000_000));
    expect(responseBytes).toHaveLength(2);
    expect(responseBytes[0]).toBeGreaterThan(1_000_000);
    expect(responseBytes[1]).toBeLessThan(500);
  } finally {
    unsubscribe();
    await client.close();
    await daemon.close();
  }
}, 60_000);

test("directory, Git, and npm installs reject a built-in ID", async () => {
  const root = await mkdtemp(path.join(TMP_ROOT, "paseo-builtin-install-"));
  roots.push(root);
  const directory = await fixture(root, "reserved");
  const gitDirectory = await fixture(root, "git-source");
  await writeFile(
    path.join(gitDirectory, "paseo-plugin.json"),
    JSON.stringify({ id: "reserved", requirements: { paseo: ">=0.9.2" } }),
  );
  execFileSync("git", ["init", "-q", gitDirectory]);
  execFileSync("git", [
    "-C",
    gitDirectory,
    "-c",
    "user.name=Paseo Tests",
    "-c",
    "user.email=paseo@example.test",
    "add",
    ".",
  ]);
  execFileSync("git", [
    "-C",
    gitDirectory,
    "-c",
    "user.name=Paseo Tests",
    "-c",
    "user.email=paseo@example.test",
    "commit",
    "-qm",
    "fixture",
  ]);
  const daemon = await createTestPaseoDaemon({
    daemonVersion: "0.9.2",
    pluginsEnabled: false,
    builtinPlugins: new BuiltinPluginLoader(root, ["reserved"]),
  });
  const client = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws`, appVersion: "0.9.2" });
  try {
    await client.connect();
    await expect(client.installDirectoryPlugin(directory)).rejects.toThrow(
      /reserved for a built-in/,
    );
    await expect(
      client.installPluginSource({ source: pathToFileURL(gitDirectory).href }),
    ).rejects.toThrow(/reserved for a built-in/);
    await expect(
      client.installPluginSource({ source: "npm:unused-fixture", id: "reserved" }),
    ).rejects.toThrow(/reserved for a built-in/);
    expect(await client.listPlugins()).toEqual([]);
  } finally {
    await client.close();
    await daemon.close();
  }
}, 60_000);

test("bundled Factory serves per-project state without the retired controller RPCs", async () => {
  const root = await mkdtemp(path.join(TMP_ROOT, "factory-project-rpc-"));
  roots.push(root);
  const version = "0.11.0-beta.3.vorteo.254";
  const daemon = await createTestPaseoDaemon({
    daemonVersion: version,
    pluginsEnabled: false,
    builtinPlugins: new BuiltinPluginLoader(resolveBuiltinPluginsRoot(), ["factory"]),
  });
  const client = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws`, appVersion: version });
  try {
    await client.connect();
    const opened = await client.openProject(root);
    if (!opened.workspace) throw new Error(opened.error ?? "Test workspace did not open");
    const projectId = opened.workspace.projectId;
    const beforeWorkspaces = await client.fetchWorkspaces();
    const beforeAgents = await client.fetchAgents();
    const state = ProjectFactoryStateSchema.parse(
      await client.invokePluginRpc("factory", "factory.project.get", { projectId }),
    );
    expect(state).toMatchObject({ projectId, state: "off", repository: null });
    expect(state.serverId).toBeTruthy();
    await expect(
      client.invokePluginRpc("factory", "factory.project.enable", { projectId, repository: "x" }),
    ).rejects.toThrow();
    for (const method of [
      "factory.setup",
      "factory.install",
      "factory.controls",
      "factory.control",
      "factory.snapshot",
      "activity.receipts",
    ]) {
      await expect(client.invokePluginRpc("factory", method, { projectId })).rejects.toThrow();
    }
    expect((await client.fetchWorkspaces()).entries).toEqual(beforeWorkspaces.entries);
    expect((await client.fetchAgents()).entries).toEqual(beforeAgents.entries);
  } finally {
    await client.close();
    await daemon.close();
  }
}, 60_000);

test("Lean setup capability and approval reach the real authenticated Host WebSocket", async () => {
  const root = await mkdtemp(path.join(TMP_ROOT, "factory-setup-ws-"));
  roots.push(root);
  const repo = path.join(root, "checkout");
  execFileSync("git", ["init", "-q", repo]);
  execFileSync("git", [
    "-C",
    repo,
    "remote",
    "add",
    "origin",
    "https://github.com/fixture/app.git",
  ]);
  const token = "fixture-token";
  const commit = "a".repeat(40);
  const tree = "b".repeat(40);
  vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
    const url = new URL(input);
    if (url.origin !== "https://api.github.com" || !url.pathname.startsWith("/repos/fixture/app"))
      throw new Error(`Unexpected setup fixture request ${url.pathname}`);
    expect(new Headers(init?.headers).get("Authorization")).toBe(`Bearer ${token}`);
    if (url.pathname === "/repos/fixture/app")
      return Response.json({ full_name: "fixture/app", default_branch: "main" });
    if (url.pathname.endsWith("/git/ref/heads/main"))
      return Response.json({ ref: "refs/heads/main", object: { type: "commit", sha: commit } });
    if (url.pathname.endsWith("/git/commits/" + commit))
      return Response.json({ sha: commit, tree: { sha: tree } });
    if (url.pathname.endsWith("/git/trees/" + tree))
      return Response.json({ sha: tree, truncated: false, tree: [] });
    throw new Error(`Unexpected setup fixture request ${url.pathname}`);
  });
  const daemon = await createTestPaseoDaemon({
    daemonVersion: "26.11.2800",
    pluginsEnabled: false,
    auth: { password: hashDaemonPassword("fixture-password") },
    builtinPlugins: new BuiltinPluginLoader(resolveBuiltinPluginsRoot(), ["factory"]),
    createLeanGitHub: (readMachineCount) =>
      createLeanGitHubClient(readMachineCount, async () => token),
  });
  const client = new DaemonClient({
    url: `ws://127.0.0.1:${daemon.port}/ws`,
    appVersion: "26.11.2800",
    clientType: "browser",
    password: "fixture-password",
  });
  try {
    await client.connect();
    expect(client.getLastServerInfoMessage()?.features?.factoryLeanSetup).toBe(true);
    const result = await client.addProject(repo);
    if (!result.project) throw new Error(result.error ?? "Fixture project registration failed");
    const { projectId } = result.project;
    expect(
      await client.invokePluginRpc("factory", "factory.lean.config.read", { projectId }),
    ).toMatchObject({
      repository: "fixture/app",
      defaultBranch: "main",
      commit,
      proposalMode: "github",
    });
    await expect(
      client.invokePluginRpc("factory", "factory.lean.config.propose", {
        projectId,
        repository: "fixture/app",
        defaultBranch: "main",
        baseCommit: commit,
        content: "{}",
      }),
    ).rejects.toThrow("Unlock installation owner controls");
    await expect(
      client.invokePluginRpc("factory", "factory.project.enable", {
        projectId,
        repository: "fixture/app",
        mode: "lean",
      }),
    ).rejects.toThrow("Reload Vorteo");
  } finally {
    await client.close();
    await daemon.close();
    vi.unstubAllGlobals();
  }
}, 60_000);

---
name: paseo-plugin
description: Build, install, manage, or troubleshoot Vorteo plugins (UI panels, screens, sidebar, slash commands, composer pills, attachments, timeline, themes, hooks, RPCs). Not for core Vorteo edits.
---

# Vorteo plugins

Build or manage the requested plugin directly. Use the current public docs to catch contract changes, but keep working from this skill if the network is unavailable.

Use the user's request and current conversation as input, including any arguments supplied with the skill invocation.

## Check current documentation

Fetch [https://paseo.sh/llms.txt](https://paseo.sh/llms.txt) first. Select and fetch the current plugin Markdown pages from that index before changing a plugin:

- [Plugin quickstart](https://paseo.sh/docs/plugins.md) ([browser page](https://paseo.sh/docs/plugins))
- [Publishing](https://paseo.sh/docs/plugins/publishing.md): npm package contents, dependencies, Git preparation, and private registries.
- [Plugin reference](https://paseo.sh/docs/plugins/reference.md) ([browser page](https://paseo.sh/docs/plugins/reference))

Use the deployed docs when they disagree with this skill. Do not send the user away to read them instead of completing the work.

In the Vorteo repository, use `public-docs/plugins/reference.md` for the checkout's API, including unreleased changes. Use `docs/plugins.md` for maintainer guidance. Complete contracts belong in the public docs; this skill indexes the references and examples.

## Reference guides (read only what matches the task)

- [UI surfaces & mobile](references/ui-surfaces.md) — workspace panels, screens, sidebar items, SDK import boundaries, and mobile audit.
- [Server, SDK, and hooks](references/server-and-hooks.md) — `usePaseo()`, daemon RPCs/subscriptions, `before("agent.session_open")` tools/MCP servers, and `paseo plugin logs`.
- [Composer, timeline, and themes](references/composer-timeline-themes.md) — attachment sources, client slash commands, composer pills, timeline transformers/renderers/daemon rows, and themes.
- [Publishing and troubleshooting](references/publishing-and-troubleshooting.md) — `OVERVIEW.md` listing contract and common failure diagnostics.

## What a plugin can contribute

Pick the contribution that matches the request. Most plugins combine several: a slash command that calls an RPC, which appends a timeline row, which a renderer draws.

- **Screen and sidebar item** (`addScreen` + `addSidebarHeaderItem`/`addSidebarFooterItem`): Full screen of plugin UI, or sidebar header/footer rows opening a screen or popover — [UI surfaces](references/ui-surfaces.md); reference.md → Screens and sidebar items.
- **Workspace panel** (`addWorkspacePanel`): Tab beside agents, terminals, files, and diffs (`locations: ["explorer"]` for Explorer) — [UI surfaces](references/ui-surfaces.md); reference.md → Workspace panels.
- **File panel** (`addFilePanel`): View or edit a matching file inside the file tab via its file handle — reference.md → File panels; `plugin-examples/pdf-panel`, `plugin-examples/markdown-panel`.
- **Command Center item** (`addCommandCenterItem`): Global, workspace, or agent action reachable from ⌘K — reference.md → Command Center items.
- **Client slash command** (`addSlashCommand`): `/command args` in the composer running plugin code instead of prompting the agent — [Composer & timeline](references/composer-timeline-themes.md); reference.md → Slash commands.
- **Composer pill** (`addComposerPill`): Per-agent button in the composer track bar next to Tasks and Subagents — [Composer & timeline](references/composer-timeline-themes.md); reference.md → Composer pills.
- **Timeline transformer** (`addTimelineTransformer` + `addTimelineRenderer`): Replace, explode, or hide a built-in timeline item, including while it streams — [Composer & timeline](references/composer-timeline-themes.md); `plugin-examples/timeline-items`, `plugin-examples/inline-thinking`.
- **Timeline row** (`paseo.agents.ref(id).timeline.append(...)`): Push a plugin-owned row into an agent timeline from a server handler and update it later — [Composer & timeline](references/composer-timeline-themes.md).
- **Attachment source** (`client.addAttachmentSource` + `server.handle`): Attach a searchable external resource (e.g., an issue) to a prompt — [Composer & timeline](references/composer-timeline-themes.md); `plugin-examples/linear`.
- **Theme** (`addTheme`): Light or dark palette under Settings → Appearance — [Composer & timeline](references/composer-timeline-themes.md); `plugin-examples/catppuccin`.
- **Plugin RPC** (`defineRpc` + `server.handle` + `useRpc`): Daemon-side work outside normal Vorteo operations (vendor APIs, credentials, local files) — [Server & hooks](references/server-and-hooks.md).
- **Plugin subscription** (`defineSubscription` + `server.handle` + `useSubscription`): Daemon handler pushing events while a surface listens (top-level `Uint8Array` rides as binary) — [Server & hooks](references/server-and-hooks.md); `plugin-examples/diff-watch`, `plugin-examples/media-stream`.
- **Lifecycle events** (`server.on`): Observe agent/workspace lifecycle, inspect ended turns, answer permission requests — [Lifecycle hooks](https://paseo.sh/docs/plugins/reference.md#lifecycle-hooks).
- **Creation and launch hooks** (`server.before`): `agent.create` edits saved config; `agent.session_open` adds launch-only `env`/`tools`/`mcpServers`; `workspace.create` chooses isolation — [Server & hooks](references/server-and-hooks.md); [Before hooks](https://paseo.sh/docs/plugins/reference.md#before-hooks).
- **Vorteo SDK** (`usePaseo()` / handler `{ paseo }`): Normal Vorteo operations (workspaces, agents, providers, config) — [Server & hooks](references/server-and-hooks.md).

Lifecycle examples:

- Log all eleven hooks: [lifecycle-logger](https://github.com/getpaseo/paseo/tree/main/plugin-examples/lifecycle-logger)
- Follow-ups, permissions, environment, provider switching, worktrees: [lifecycle-actions](https://github.com/getpaseo/paseo/tree/main/plugin-examples/lifecycle-actions)
- Inject launch-only MCP servers and save Codex sandbox/approval options: [agent-configuration](https://github.com/getpaseo/paseo/tree/main/plugin-examples/agent-configuration)
- Attach a tool to selected agents: [agent-tools](https://github.com/getpaseo/paseo/tree/main/plugin-examples/agent-tools)

## Create the project

Use an absolute path on the daemon machine. `init` writes files but does not install packages.

```bash
paseo plugin init /absolute/path/to/my-plugin
cd /absolute/path/to/my-plugin
npm install
```

Generated layout: `paseo-plugin.json`, `OVERVIEW.md`, `package.json`, `tsconfig.json`, `index.client.tsx`, `index.server.ts`, `client/greeting.tsx`, `server/greeting.ts`, `shared/greeting.ts`.

Manifest (`paseo-plugin.json`): `{ "id": "my-plugin", "requirements": { "paseo": ">=0.8.0" } }`. Keep `requirements.paseo` accurate whenever creating or editing a plugin (`init` uses `>=` followed by the CLI version). Raise the minimum when adopting newer APIs; add an upper bound when a later Vorteo release is incompatible; use npm semver ranges and include beta versions explicitly when targeting betas. Missing requirements mean `<0.8.0` (complete the 0.8 entry migration first). Verify compatibility with both the daemon and the app. See [requirements](https://paseo.sh/docs/plugins/reference#requirements).

Each runtime has its own optional entry (`.ts` or `.tsx`; at least one required):

- `index.client.tsx` and `client/` — App runtime
- `index.server.ts` and `server/` — Daemon subprocess
- `shared/` — Both (Zod contracts and plain values only; no Node or React Native APIs)

Do not put any other code modules in the plugin root. A client import of `server/`, a server import of `client/`, any `node:` import reachable from client code, or a relative import to another root code file is a compile error. Default-export `contribute(client: PluginClientContext)` / `contribute(server: PluginServerContext)` and return a cleanup function (may be async) to clear timers, watchers, sockets, and subscriptions. Every client `add*` method returns an idempotent remover. Vorteo runs entry cleanup first, removes remaining registrations, rejects pending RPCs, closes the plugin session, and stops the subprocess on stop.

## Hosts and trust

Plugins are installed per daemon and are trusted, unsandboxed code. Backend code can access files, processes, credentials, and network services on the daemon machine. Client contributions run inside the Vorteo app. Do not install a plugin the user has not authorized or source code you have not inspected.

### Check the global switch before installing

Identify the target daemon and inspect its root `pluginsEnabled` value in `config.json`. For the local daemon, `paseo daemon status --json` reports its `home`; the file is `<home>/config.json`. Treat a missing field as `false`. Do not infer the global value from a plugin's `disabled` status, because an individual plugin can also be disabled.

If `pluginsEnabled` is already `true`, continue without asking the user to enable it.

If it is false or absent, stop and ask the user for explicit permission before editing or enabling anything. Include this warning in the request:

> Plugins are trusted, unsandboxed code. Backend plugin code can access your daemon machine, including files, processes, credentials, and network services. Client plugin code runs inside the Vorteo app. May I enable plugins on this daemon?

Do not continue unless the user agrees. After permission:

1. Preserve the rest of `config.json` and set the root `pluginsEnabled` field to `true`.
2. Run `paseo reload --json` against that daemon.
3. Require `pluginsEnabled` in `appliedPaths`, or accept an empty `appliedPaths` only after re-reading the file and confirming the live plugin catalog is enabled.
4. Run `paseo plugin ls` and verify the intended plugin reaches `running` after installation.

If the user asks to disable the global switch, set `pluginsEnabled` to `false`, run `paseo reload --json`, and verify configured plugins report `disabled`.

Do not edit a local config when the target is a remote daemon. Perform the edit on the daemon machine, or ask the user to use **Settings → Plugins → Enable plugins**. `paseo reload --host <url>` reloads the remote daemon's own file but does not edit it.

When the same screen or sidebar item exists on several connected hosts, Vorteo shows it once. The screen header has a host picker; a sidebar item uses the host of the screen on display, else the host last picked in one of the plugin's screens. The selected host owns the bundle, SDK calls, RPCs, and query cache. An offline selected host does not fall through to another host. Attachment sources stay scoped to the composer's host.

## Typecheck and manage

When editing a plugin, typecheck its source before install or reload:

```bash
npm run typecheck
paseo plugin install /absolute/path/to/plugin [--id another-runtime-id]
paseo plugin install npm:@acme/paseo-review[@1.2.0]
paseo plugin install github:owner/repository [--ref main]
paseo plugin update my-plugin
paseo plugin ls
paseo plugin reload my-plugin
paseo plugin logs my-plugin
paseo plugin disable|enable|remove my-plugin
```

For npm, ensure npm is on the daemon's `PATH`; use that host's registry configuration and credentials. Install selectors choose content once; they do not pin updates. `install` and `add` are aliases. Follow the [publishing guide](https://paseo.sh/docs/plugins/publishing.md) for package contents and preparation; see [Publishing and troubleshooting](references/publishing-and-troubleshooting.md) for the `OVERVIEW.md` contract.

Use `--host <url>` when managing a daemon other than the CLI default. A Git source that must install or generate something declares `build` in `paseo-plugin.json` as a list of argv arrays; Vorteo runs them without a shell on install and update and keeps the old version if one fails. Plugin source edits require `paseo plugin reload`; config changes to the global switch require `paseo reload`. A failed plugin reload stays failed; inspect `paseo plugin ls` for the load error and `paseo plugin logs <id>` for subprocess output, fix the source, typecheck, and reload again. `remove` keeps local source directories and deletes managed Git/npm installations.

Do not restart the daemon to load source changes. Restarting it can kill the agent performing the work.

For an old mixed entry, follow the standalone [runtime-entry migration guide](https://paseo.sh/docs/plugins/migration) mechanically.

## Verify the outcome

After a change:

1. Run `npm run typecheck`.
2. Install or reload the exact runtime ID.
3. Run `paseo plugin ls` and require `running` with no error.
4. Confirm the contribution on the intended host. Open the Command Center with **⌘K** (macOS) or **Ctrl+K** (Windows/Linux). Type `/` in the composer for slash commands. For timeline work, run an agent turn that produces the source item and watch it while it streams, not only after it completes. For UI work, check a wide desktop window and a compact/mobile client, and switch theme to confirm text still uses `foreground` / `foregroundMuted`.
5. Exercise the changed action or RPC, including its error state.

For common failure diagnostics, see [Publishing and troubleshooting](references/publishing-and-troubleshooting.md#common-failures).

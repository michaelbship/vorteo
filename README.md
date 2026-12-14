# <img src="packages/app/assets/brand/vorteo-color.png" width="48" height="48" alt="Vorteo icon" /> Vorteo (Vorton + Paseo)

- [Vorton](https://github.com/terran-labs/vorton) is a visual control plane for AI operating systems and software factories.
- Vorteo extends [Paseo](https://github.com/getpaseo/paseo) for direct Vorton integration. It adds multi-account pooling, horizontal remote Workers, usage visibility, reusable profiles, task goals, cross-device message queuing, and a refined interface. I've used it to build large open-source projects such as [Freed](https://freed.wtf), and I'm sharing it as open source so other developers can get maximum agentic leverage.

## Intelligent Frontier Account Pooling

Connect multiple Codex, Claude and Antigravity accounts and distribute tasks across them. See usage and reset windows beside reusable profiles that keep your model, reasoning, permissions and instructions together. When an account hits its limit, switch the thread to another account — even another provider — without leaving it; a marker shows where the model changed. See [launch presets](docs/agent-presets.md#quota-stops-and-explicit-successors).

<img width="800" alt="Vorteo environment and profile switcher" src="https://github.com/user-attachments/assets/b2489333-cb9a-4f2f-9d0b-8ee1c319923c" />

To add a device, open your installation's address on it and enter the owner password on the welcome page. Vorteo connects your installation automatically.

After sign-in, the setup guide helps you choose an appearance, pick one detected Host provider, add projects from your Projects folder (including folders where agents have already worked), and review agent tools and skills. You can skip it and reopen it from **More > Show setup again** in the sidebar. You can also skip provider selection and add providers later in Settings. Device help includes the installation address and a QR code for opening the Vorteo PWA.

## Horizontal Compute with Workers

Keep every conversation, journal, checklist, preview and LLM credential permanently on one **Vorteo Home Host**, then burst heavy work onto any number of macOS or Linux machines running the lightweight, zero-dependency Go **`vorteo-worker`** daemon over pinned TLS 1.3 mTLS.

- **Zero remote AI setup:** Remote machines do not need Claude Code, Codex, Antigravity or provider credentials installed. Threads on your Home Host inspect live telemetry, run commands, read or edit scoped files, and stream SHA-256-verified multi-gigabyte artifacts back to Home.
- **Zero-root by default, ready for shared hardware:** Each `vorteo-worker` runs strictly unprivileged inside a single OS user account with an intra-user priority queue, Tier 1 storage guardrails (`--min-free-disk`, `--max-storage`), a 4-rung floor-only pressure ladder, and a local `pressure.sock` hook for inference servers such as `oMLX`. On shared machines, run one unprivileged Worker per OS user account and optionally enable `--governor steward` for host-level RAM and disk coordination.
- **Tamper-evident custody:** Every command, file mutation, transfer and admission decision appends to an ECDSA P-256 hash-chained audit log witnessed live by connected Hosts.
- **Independent self-updates:** Workers ship on their own `node-*` release channels with Ed25519-signed manifests and automatic 60-second rollback.

See the [Workers architecture and Wire v1 API specification](docs/workers.md).

## Security & Isolation Without Mandatory Docker

- **Docker-free Host default:** Fresh Host installations (`install.sh`) run natively without requiring Docker. When you want remote isolation or extra compute, attach a linked **Worker** with a locally locked, unprivileged execution profile (`full-user` or `scoped-user` with Go `os.OpenRoot` kernel jails).
- **Optional Dev container:** You can still opt in to a local Docker Dev container (`--dev-container=yes`) behind a fail-closed network gate. Agents inside Dev can modify the container home and mounted projects while unmounted personal files stay outside their filesystem access. Keep backups of mounted projects; a container does not protect mounted files from deletion. See [security boundaries](docs/container-tailscale.md) and [Dev network gate](docs/execution-installation.md#dev-network-gate).
- **Guided legacy Dev migration:** Existing installations with a Dev container get a 4-step migration wizard in **Settings > System > Workers** that verifies and copies inert conversation history to Home, then lets you either delete Dev or replace its daemon with a supervised Worker. See [legacy Dev migration](docs/docker.md#migrating-off-legacy-dev-containers).

<img width="400" alt="Vorteo host versus dev container permissions authorization." src="https://github.com/user-attachments/assets/2429afbe-65fb-41d5-9899-b7c7aea20d04" />

## Power Tools to Manage Your Fleet

- **Open Dashboard above all factories.** See each project's headline metric and collected history across connected environments. Filter by project, environment, workspace, thread or time range, or review newsletter issues and audience growth.

- **Use less data on slow connections.** Vorteo saves data automatically when your browser asks for it, using system fonts and keeping diagrams as readable source until requested. Toggle **Enable data saver** on the startup screen, or return to automatic in **Settings > Interface > Fonts**. See [data saving](docs/vorteo-customizations.md#projects-devices-and-interface).

- **Try a workspace before connecting.** Choose **Demo** on the browser welcome page to explore simulated projects, tasks, conversations, files and changes across six Vorton themes (Dark Star by default) with a persistent zoom slider (`Cmd/Ctrl +`/`-`). Demo edits stay in the current browser tab.

- **Stop starting the same workspace twice.** New workspace suggests related active workspaces and lets you continue there with your draft, attachments and model. Turn suggestions off in **Settings > New workspace**.

- **Keep your sidebar across devices.** Project and workspace order, nested folders, expanded sections, grouping and filters sync across connected devices. Focus the sidebar on one project or folder with a breadcrumb back out.

- **Find any setting.** Settings is one scrolling page in two groups: **This device** and **Vorteo**. **System** opens with a Health list and Fix buttons for anything needing attention, followed by **Workers**. Typo-tolerant search jumps to the exact row.

- **Track a build across threads.** Each thread keeps its persistent checklist beside or below the conversation, and the workspace flower combines progress across active threads. Blocked tasks explain their blocker and wake when monitored prerequisites clear. The **Build queue** card shows running and waiting jobs. See [checklists and workspace progress](docs/vorteo-customizations.md#goals-queues-and-supervised-workers).

- **Review what agents build.** Agents publish pages, slide decks, images and PDFs as frozen versions, shown as a tile in the conversation and linked from their replies so one click opens the page. Rate them, compare options, or open one in your browser to click an element and send feedback straight back to the agent. See [previews gallery](docs/preview-gallery.md).

- **Keep a decision journal.** Agents record critical decisions and verified progress in an append-only, timestamped journal card.

- **Answer agents from anywhere.** When an agent needs a decision, it opens a question card with a recommended answer and optional inline audio, video or image comparisons. The left sidebar collects waiting questions across all projects beside a **Quota** card showing every account's remaining headroom.

- **Cross-device, server-managed message queuing.** Line up messages with files or images, then edit, reorder, pause and send them from any device. The daemon executes queued work even while your browser is offline.

<img width="400" alt="Server managed cross-device message queuing." src="https://github.com/user-attachments/assets/59dfdb03-e1ec-40d2-b66e-9683134e3811" />

- **Reviewed updates and queued restarts.** Submit source updates for approval with an exact review link, queue restarts behind active turns while your browser is closed, or opt in to automatic routine installation controls. Safety snapshots and verified rollback come first. See [reviewed source updates](docs/execution-installation.md#reviewed-source-updates).

<img width="400" alt="Queued daemon upgrades" src="https://github.com/user-attachments/assets/3a1c344d-42ac-4da7-8fb0-b5059b3c280f" />

- **Stay current on your channel.** Pick **Stable** or **Beta** and manual or automatic installation per host. Follow every upgrade step live in **Settings > System**, cancel or defer an offline Dev container during a safe pause, and roll back from Installation controls if needed. See [release updates](docs/execution-installation.md#release-updates).

- **Pick up after usage limits.** When a Claude or Codex account hits its limit, stopped threads wait for the reset and resume in order after verifying completed work. One card above the composer names the account, shows the reset window and offers recovery actions. See [quota behavior](docs/agent-presets.md#quota-stops-and-explicit-successors).

- **Delegate to local or alternate-provider sub-agents.** Assign a worker account and profile per supervisor, including alternate providers or local Pi endpoints, with a finite or uncapped concurrency limit. Track child work underneath its parent task even across separate worktrees.

<img width="400" alt="Frontier delegation to local workers" src="https://github.com/user-attachments/assets/fb255faa-8e19-4f28-8ec8-55a8b253ed2a" />

- **Inspect what survives compaction.** Expand any compaction marker to read, copy or export the saved summary and inspect token counts.

- **Give Codex a goal.** Set an objective with an optional token budget, follow status and usage, and pause or resume anytime. Agents can also revise their own goal within authorized scope while preserving usage, budgets and restart holds.

<img width="400" alt="Server authoritative goal direction for the Codex integration" src="https://github.com/user-attachments/assets/ed51f89f-077f-43c3-90b6-768ad8a4538d" />

- **Run a per-project Factory.** Operate a GitHub repository in **Crew** mode (Triage, Foreman, Builds, Releases and Mechanic role agents) or **Lean** mode (policy-driven issue Builders). Run `vorteo factory setup` to register a checkout and enable it from the project menu. See [Factory](docs/factory.md).

- **Standing workspaces and schedules.** Workspaces with active schedules or archive protection appear in **Standing** and resist accidental archival until you clear protection or end the schedule.

<img width="400" alt="Protected and scheduled workspaces" src="https://github.com/user-attachments/assets/757352aa-a2e7-457d-b95f-7ded601444f7" />

- **Tailor your own installation.** Every daemon keeps a protected **Vorteo System** project pointed at the running checkout so standing upkeep and installation updates branch from the live code. See [Vorteo System project](docs/system-project.md).

- **Attach Workers or legacy environments in one workspace.** In the composer chooser, attach one or more linked **Workers** to a thread (or select an optional legacy Dev container) while preserving draft text and uploaded files.

- **Let agents use a browser.** Enable the daemon's disposable headless Chromium (or run `vorteo browser host`) so agents can browse, click and capture screenshots with an empty profile and strict private-network and origin filtering. See [browser tools for Host agents](docs/execution-installation.md#browser-tools-for-host-agents).

See [Vorteo customizations](docs/vorteo-customizations.md) for the complete feature inventory and [VORTEO_CHANGELOG.md](VORTEO_CHANGELOG.md) for changes by version.

## Install

Run this on the Mac or Linux computer that will host Vorteo, or give it to your agent:

```sh
curl -fsSL https://github.com/terran-labs/vorteo/releases/latest/download/install.sh | bash
```

Preview the complete setup without changing any files, services or settings:

```sh
curl -fsSL https://github.com/terran-labs/vorteo/releases/latest/download/install.sh | bash -s -- --demo
```

Demo mode asks the setup questions, shows the plan, animates builds and displays simulated completion. Press `Ctrl+C` to leave early, or add `--yes` to accept defaults.

Use `vorteo` for installation and CLI commands, such as `vorteo worker ls`, `vorteo factory project list` or `vorteo agent ls`. `vorteo status` shows installation state; `vorteo daemon status` shows daemon state. Run `vorteo help` for installation help, `vorteo agent --help` for command help, or `vorteo --json --help` for root CLI help. The `paseo` compatibility command remains available.

After installation or repair, the terminal prints the connection address, password-file location and a QR code when space allows, and copies the owner password to the clipboard when available.

Allow about 5 to 20 minutes for a default Host-only installation, or 15 to 60 minutes if you opt in to a Dev container (`--dev-container=yes`). Cached builds finish faster.

Authenticated provider connections receive a Default profile automatically so you can start a workspace right away.

The installer creates:

- `~/vorteo` — the installation folder (owner password in `~/vorteo/host/owner-password`)
- `~/dev` — your default Projects folder
- a native **Host-only** installation by default (no Docker required); pass `--dev-container=yes` to provision an optional Dev container (requires Docker)
- optional Tailscale access from your other devices (without Tailscale, open `http://localhost` on the host machine)

Windows (including WSL) is not supported by the installer yet; full WSL support is tracked in [#35](https://github.com/terran-labs/vorteo/issues/35).

Every later change happens in the interface, from connecting accounts and linking Workers to upgrading Vorteo. Rerunning the installer on an existing installation shows its current and latest versions and upgrades it in place while preserving its identity, agents and data — even when Docker is stopped. Custom Compose overrides require review before conversion to gate mode. See [host and container execution](docs/execution-installation.md) for details.

On Linux, Host and optional Dev share the selected Projects folder through explicit file permissions while preserving ownership; see [Projects folder](docs/execution-installation.md#projects-folder).

### Install a Worker (`vorteo-worker`)

Attach any extra Mac or Linux machine to your Home Host as an unprivileged remote Worker. No Docker, desktop AI CLIs, or LLM credentials are required on the Worker machine.

**Build and install from source** (works today; requires Go 1.24+):

```sh
git clone https://github.com/terran-labs/vorteo.git
cd vorteo/tools/vorteo-node
go build -trimpath -o ~/.local/bin/vorteo-worker ./cmd/vorteo-worker

# Preview the animated setup without touching files or services:
~/.local/bin/vorteo-worker install --demo

# Install, register the background service (LaunchAgent / systemd), and auto-detect Steward:
~/.local/bin/vorteo-worker install --listen "$(tailscale ip -4 | head -1):9443" --min-free-disk 40G
```

**Or install from a tagged `node-*` release** (once prebuilt Worker releases are published; verify `SHA256SUMS.txt` before running):

```sh
TAG="node-<version>"
curl -fsSLO "https://github.com/terran-labs/vorteo/releases/download/${TAG}/install-worker.sh"
curl -fsSLO "https://github.com/terran-labs/vorteo/releases/download/${TAG}/SHA256SUMS.txt"
shasum -a 256 -c --ignore-missing SHA256SUMS.txt
bash install-worker.sh --tag "${TAG}" --listen "$(tailscale ip -4 | head -1):9443" --min-free-disk 40G
```

Then pair the Worker to your Home Host:

1. Open **Settings > System > Workers** on your Home Host and click **Link worker**.
2. Run the printed `vorteo-worker link vnode1.<token>` command on the Worker machine.
3. Paste the returned JSON and the Worker's Tailscale `host:port` into **Settings > System > Workers** and click **Connect worker**.

Rerun `vorteo-worker install --upgrade` (or `install-worker.sh --upgrade`) to upgrade a Worker in place while preserving its ECDSA identity, linked Hosts, and signed audit chain. See [Workers architecture and operations](docs/workers.md#9-installation-operations-and-independent-self-updater) for staged-payload installs, `--governor steward`, and `scoped-user` folder jails.

### Instructions for installation agents

Run the install command. If it exits with status `3`, it printed the questions it needs answered: ask the owner each one, then rerun with the printed flags. When it finishes, give the owner the printed address and leave provider sign-in for the interface.

## Optional: your own domain with private access

Use an address such as `https://vorteo.example.com` while keeping the application reachable only through Tailscale. Give the user their working installation address first; configure a custom domain afterward when requested.

The custom-domain gateway runs separately as two containers sharing a network namespace with no published host ports: Tailscale provides private connectivity, and Caddy manages trusted HTTPS and forwards requests to Vorteo.

**Instructions for agents:**

1. Confirm the user's hostname, DNS provider and intended users. Follow the [custom-domain setup guide](docs/private-domain.md) through an authorized operator session.
2. Preserve the existing installation and working address. Keep Tailscale Funnel disabled, retain application authentication and configure the exact custom hostname and origin.
3. Configure automatic certificate renewal through DNS validation. Keep credentials outside Git and logs, restrict them to the required DNS zone and supply them only to Caddy. Persist certificate and Tailscale identity storage.
4. Verify the gateway before pointing the hostname to its private Tailscale address. For Cloudflare, use **DNS only**.
5. Verify the final address from an authorized device, including sign-in and live connectivity, and confirm access is denied outside the authorized network.

## Further Reading

- [Documentation index](docs/README.md) — complete map of every architecture, protocol, UI, testing and operations guide
- [Workers architecture, Wire v1 API specification and QoS scheduler](docs/workers.md)
- [System architecture](docs/architecture.md)
- [Host and container execution](docs/execution-installation.md)
- [Vorteo customizations beyond upstream Paseo](docs/vorteo-customizations.md)
- [Accounts and presets](docs/agent-presets.md)
- [Per-project Factory](docs/factory.md)
- [Roadmap](docs/roadmap.md)
- [Development guide](docs/development.md) (including [Chromium setup for browser testing](docs/development.md#chromium-in-the-development-container))

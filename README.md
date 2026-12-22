# <img src="packages/app/assets/brand/vorteo-color.png" width="48" height="48" alt="Vorteo icon" /> Vorteo

Vorteo is an open-source, multi-account agent operating system built for direct [Vorton](https://github.com/terran-labs/vorton) integration. It brings together frontier account pooling, autonomous per-project software factories, horizontal remote Vorteo Nodes, reusable profiles, task goals, cross-device message queuing, and a refined multi-device interface. I have used it to build large open-source projects such as [Freed](https://freed.wtf), and I share it openly so other developers can get maximum agentic leverage.

## Intelligent Frontier Account Pooling

Connect multiple Codex, Claude, Antigravity, and other provider accounts and distribute work smoothly across them. See live usage and reset windows beside reusable profiles that keep your model, reasoning, permissions, and instructions together. When an account hits its limit, you can switch accounts in the same conversation. On supported Hosts, schedule a switch after the current turn so queued messages go to the new account. See [launch presets](docs/agent-presets.md#quota-stops-and-explicit-successors).

<img width="800" alt="Vorteo environment and profile switcher" src="https://github.com/user-attachments/assets/b2489333-cb9a-4f2f-9d0b-8ee1c319923c" />

Open your installation address on any phone, tablet, or desktop and sign in with your owner password to connect automatically. The built-in setup guide walks you through appearance, provider selection, Projects folders, and agent skills, and remains available anytime under **More > Show setup again**.

## Horizontal Compute with Vorteo Nodes

Keep every conversation, journal, checklist, preview, and provider credential permanently on one **Vorteo Home Host**, then burst heavy builds, renders, and shell workloads onto any number of macOS or Linux machines running the lightweight Go **`vorteo-node`** daemon over pinned TLS 1.3 mTLS.

- **One Home Host, elastic fleet:** Threads on your Home Host inspect live machine telemetry, run commands, read or edit scoped files, and stream SHA-256-verified multi-gigabyte artifacts back to Home while keeping AI CLIs and credentials centralized on Home.
- **Unprivileged by design, ready for shared hardware:** Each `vorteo-node` runs inside a single OS user account with an intra-user priority queue, disk guardrails (`--min-free-disk`, `--max-storage`), a 4-rung pressure ladder, and a local `pressure.sock` hook for inference servers such as `oMLX`. On shared machines, run one Node per OS user account and pair with `--governor steward` for host-level RAM and disk coordination.
- **Tamper-evident custody:** Every command, file mutation, transfer, and admission decision appends to an ECDSA P-256 hash-chained audit log witnessed live by connected Hosts.
- **Signed Host-initiated updates:** Nodes ship on independent `node-*` release channels with Ed25519-signed manifests, Host-triggered updates from **Settings > System > Nodes** or `vorteo node update`, and automatic 60-second rollback.

See the [Vorteo Node architecture and Wire v1 API specification](docs/nodes.md).

## Native Execution & Isolation

- **Native macOS and Linux execution:** Fresh installations run directly on your Host, and linked **Vorteo Nodes** enforce locally locked, unprivileged execution profiles (`full-user` for full compute, or `scoped-user` with Go `os.OpenRoot` kernel directory jails for bounded file access).
- **Guided legacy Dev migration:** Existing installations that still have a legacy Dev container include a 4-step wizard in **Settings > System > Nodes** that verifies and transfers conversation history to Home, then saves a recovery image and removes the container after confirmation. Set up new Nodes separately. See [legacy Dev migration](docs/docker.md#migrating-off-legacy-dev-containers).

<img width="400" alt="Vorteo host versus dev container permissions authorization." src="https://github.com/user-attachments/assets/2429afbe-65fb-41d5-9899-b7c7aea20d04" />

## Power Tools to Manage Your Fleet

- **Factories for Every Project.** Operate any GitHub repository as an autonomous software factory in **Crew** mode (Triage, Foreman, Builds, Releases, and Mechanic role agents) or **Lean** mode (policy-driven issue Builders). Run `vorteo factory setup` to register a checkout and enable it from the project menu. See [Factory](docs/factory.md).

- **Delegate to local or alternate-provider sub-agents.** Assign a worker account and profile per supervisor, including alternate providers or local Pi endpoints, with a finite or uncapped concurrency limit. Track child work underneath its parent task across separate worktrees.

<img width="400" alt="Frontier delegation to local workers" src="https://github.com/user-attachments/assets/fb255faa-8e19-4f28-8ec8-55a8b253ed2a" />

- **Cross-device, server-managed message queuing.** Line up messages with files or images, then edit, reorder, pause, and send them from any device. The daemon executes queued work continuously even while your browser is closed.

<img width="400" alt="Server managed cross-device message queuing." src="https://github.com/user-attachments/assets/59dfdb03-e1ec-40d2-b66e-9683134e3811" />

- **Give Codex a goal.** Set an objective with an optional token budget, follow status and usage live, and pause or resume anytime. Agents can revise their goal within authorized scope while preserving usage, budgets, and restart holds.

<img width="400" alt="Server authoritative goal direction for the Codex integration" src="https://github.com/user-attachments/assets/ed51f89f-077f-43c3-90b6-768ad8a4538d" />

- **Automatic recovery after usage limits.** With account moves enabled, a stopped thread can continue on another account or the next available model in its profile. Otherwise, waiting threads resume in order after the reset and verify completed work. One card above the composer names the account, shows the reset window, and offers instant recovery actions. See [quota behavior](docs/agent-presets.md#quota-stops-and-explicit-successors).

- **Track builds across threads.** Each thread maintains a persistent checklist beside or below the conversation, and the workspace flower combines progress across active threads. Blocked tasks explain their prerequisite and wake automatically when monitored conditions clear, alongside a live **Build queue** card. See [checklists and workspace progress](docs/vorteo-customizations.md#goals-queues-and-supervised-workers).

- **Review what agents build.** Agents publish pages, slide decks, images, and PDFs as versioned snapshots, shown as a tile in the conversation and linked from their replies so one click opens the page. Rate them, compare options, or open one in your browser to click an element and send feedback straight back to the agent. See [previews gallery](docs/preview-gallery.md).

- **Answer agents from anywhere.** When an agent needs a decision, it opens a question card with a recommended answer and optional inline audio, video, or image comparisons. Answers save immediately and wait their turn in the message queue. The sidebar collects waiting questions across all projects beside a live **Quota** card showing every account's remaining headroom. Turn on **Question notifications** in a browser or installed web app to get a push for each new question, even with Vorteo closed.

- **Reviewed updates and queued restarts.** Submit source updates for approval with an exact review link, queue restarts behind active turns while your browser is closed, or opt in to automatic routine installation controls. Safety snapshots and verified rollback come first. See [reviewed source updates](docs/execution-installation.md#reviewed-source-updates).

<img width="400" alt="Queued daemon upgrades" src="https://github.com/user-attachments/assets/3a1c344d-42ac-4da7-8fb0-b5059b3c280f" />

- **Stay current on your channel.** Pick **Stable** or **Beta** and manual or automatic installation per host. Follow every upgrade step live in **Settings > System**, pause safely behind active work, and roll back from Installation controls whenever needed. See [release updates](docs/execution-installation.md#release-updates).

- **Standing workspaces and schedules.** Workspaces with active schedules or archive protection appear in **Standing** and stay pinned until you clear protection or end the schedule.

<img width="400" alt="Protected and scheduled workspaces" src="https://github.com/user-attachments/assets/757352aa-a2e7-457d-b95f-7ded601444f7" />

- **Attach Nodes to any thread.** In the composer chooser, attach one or more linked **Vorteo Nodes** (with an optional Primary Node) while preserving draft text and uploaded files.

- **Watch and control this Mac's Node from the menu bar.** `Vorteo Node.app` keeps linked Hosts visible above Stats, Jobs, History and Preferences. Check resources, pause the queue, review the last 20 jobs, verify the signed audit log and manage power and login settings. Each section remembers whether you left it open.

<img width="320" alt="Vorteo Node macOS menu bar monitor" src="docs/images/vorteo-node-menubar.png" />

- **Open Dashboard across all factories.** See each project's headline metric and collected history across connected environments. Filter by project, workspace, thread, or time range, or review newsletter issues and audience growth.

- **Let agents use a browser.** Enable the daemon's disposable headless Chromium (or run `vorteo browser host`) so agents can browse, click, and capture screenshots with a fresh profile and strict private-network and origin filtering. See [browser tools for Host agents](docs/execution-installation.md#browser-tools-for-host-agents).

- **Tailor your own installation.** Every daemon keeps a protected **Vorteo System** project pointed at the running checkout so standing upkeep and installation updates branch cleanly from live code. See [Vorteo System project](docs/system-project.md).

- **Keep a decision journal.** Agents record critical decisions and verified progress in an append-only, timestamped journal card.

- **Inspect what survives compaction.** Expand any compaction marker to read, copy, or export the saved summary and inspect token counts.

- **Threads in folders.** On a Host that files threads in folders, the sidebar shows your threads in folders by default. The first time, it makes a folder for each Project and Space in the order you already had. Drag threads and folders on the web, or use a folder's menu or a thread's **Move to folder** button; let **Tidy** fold away folders that hold a single thread (with Undo), switch to **By directory** to group threads by where they work, and **Focus** the sidebar on one folder. See the Folder sidebar entries in [Vorteo customizations](docs/vorteo-customizations.md) and the protocol's [folders that hold threads](docs/protocol-compatibility.md#folders-that-hold-threads).

- **Keep your sidebar across devices.** Project and workspace order, nested folders, expanded sections, grouping, and filters sync across connected devices. Focus the sidebar on one project or folder with a breadcrumb back out.

- **Continue related active workspaces.** New workspace suggests related active workspaces and carries your draft, attachments, and model straight over. Configure suggestions in **Settings > New workspace**.

- **Find any setting fast.** Settings has ten sections in four groups: **AI**, **Work**, **This device** and **System**, each opening on its own page. **Host & Updates** opens with a Health list and Fix buttons for anything needing attention, and typo-tolerant search covers all sections and jumps directly to the matching row.

- **Explore with Demo mode.** Choose **Demo** on the browser welcome page to explore simulated projects, tasks, conversations, files, and changes across six Vorton themes (Dark Star by default) with a persistent zoom slider (`Cmd/Ctrl +`/`-`). Demo edits stay inside the current browser tab.

- **Stay responsive on slow connections.** Vorteo adapts automatically when your browser signals reduced data usage, switching to system fonts and loading diagrams on demand. Toggle **Enable data saver** on the startup screen or in **Settings > Interface > Fonts**. See [data saving](docs/vorteo-customizations.md#projects-devices-and-interface).

See [Vorteo customizations](docs/vorteo-customizations.md) for the complete feature inventory and [VORTEO_CHANGELOG.md](VORTEO_CHANGELOG.md) for changes by version.

## Install

Run this on the Mac or Linux computer that will host Vorteo, or hand it to an agent:

```sh
curl -fsSL https://github.com/terran-labs/vorteo/releases/latest/download/install.sh | bash
```

Preview the animated setup first with `--demo`:

```sh
curl -fsSL https://github.com/terran-labs/vorteo/releases/latest/download/install.sh | bash -s -- --demo
```

Installation takes about 5 to 20 minutes, creates `~/vorteo` (owner password in `~/vorteo/host/owner-password`) and `~/dev` (default Projects folder), prints your private connection address and QR code, and upgrades in place on reruns while preserving identity, agents, and data. Every setting, provider account, Node link, and update afterward lives in the interface. Use `vorteo` for CLI commands (`vorteo status`, `vorteo node ls`, `vorteo factory project list`, `vorteo help`). Windows and full WSL support are tracked in [#35](https://github.com/terran-labs/vorteo/issues/35). See [host execution and installation](docs/execution-installation.md) for advanced flags and Linux folder sharing.

### Install a Vorteo Node

Run this on any extra Mac or Linux machine you want to connect to your Home Host as a remote Node:

```sh
curl -fsSL https://github.com/terran-labs/vorteo/releases/download/node-26.12.15-beta.13/install-worker.sh | bash
```

Preview the animated setup first with `--demo`:

```sh
curl -fsSL https://github.com/terran-labs/vorteo/releases/download/node-26.12.15-beta.13/install-worker.sh | bash -s -- --demo
```

The installer automatically resolves and SHA-256-verifies the latest `vorteo-node` binary, registers the background service (LaunchAgent or systemd), and detects Steward when present. Interactive Mac installs offer the menu bar monitor (`Vorteo Node.app`). On Linux, pass `--tray` to add the [desktop monitor](docs/nodes.md#linux-desktop-tray-vorteo-node-tray). Once the next `node-*` release is published, `install-node.sh` becomes the unified installer URL, and once the next stable Vorteo release is promoted, `releases/latest/download/install-node.sh` works with no version tag. Pair the Node from **Settings > System > Nodes > Add node** on your Home Host, and rerun the same command anytime to upgrade in place while keeping its ECDSA identity, linked Hosts, and signed audit chain. See [Vorteo Node operations](docs/nodes.md#9-installation-operations-and-independent-self-updater) for `scoped-user` directory jails, offline payloads, and source builds.

### Instructions for installation agents

Run either install command directly. If it exits with status `3`, it printed the questions it needs answered: ask the owner each one, then rerun with the printed flags. When it finishes, give the owner the printed address and leave provider sign-in for the interface.

## Your Own Domain, Privately

Open Vorteo at a memorable address like `https://vorteo.yourdomain.com` from your phone, tablet, or laptop with trusted HTTPS, while keeping your entire installation private inside your Tailscale network.

```mermaid
flowchart LR
  D["Your devices (Tailscale)"] -->|"Private HTTPS"| G["Private Gateway (Tailscale + Caddy)"]
  G -->|"Private proxy"| H["Vorteo Home Host"]
```

- **Private by default:** The gateway runs as two isolated containers sharing a network namespace with zero published host ports and Tailscale Funnel disabled.
- **Automatic trusted TLS:** Caddy mints and renews Let's Encrypt certificates through DNS validation, keeping scoped DNS credentials outside Git and logs.
- **Zero disruption:** Add a custom domain after your base installation is already working; your original address and owner authentication stay intact alongside it.

**Hand this to an agent:** Ask an authorized operator agent to follow the [custom-domain setup guide](docs/private-domain.md). It will confirm your hostname and DNS provider, keep credentials scoped and outside Git, set Cloudflare records to **DNS only**, persist certificate and Tailscale identity storage, verify sign-in from an authorized device, and confirm access stays private outside your tailnet.

## Further Reading

- [Documentation index](docs/README.md): complete map of every architecture, protocol, UI, testing, and operations guide
- [Vorteo Node architecture, Wire v1 API specification, and QoS scheduler](docs/nodes.md)
- [System architecture](docs/architecture.md)
- [Host execution and installation](docs/execution-installation.md)
- [Vorteo customizations](docs/vorteo-customizations.md)
- [Accounts and presets](docs/agent-presets.md)
- [Per-project Factory](docs/factory.md)
- [Roadmap](docs/roadmap.md)
- [Development guide](docs/development.md) (including [Chromium setup for browser testing](docs/development.md#chromium-in-the-development-container))

## Origin

Vorteo began as a fork of [Paseo](https://github.com/getpaseo/paseo), a great open-source foundation for running coding agents across devices. Vorteo builds on that work with multi-account pooling, per-project Factories, horizontal remote Vorteo Nodes, server-managed queuing, and direct Vorton integration.

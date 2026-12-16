# Container operations

This page is the reference for Vorteo's optional Dev container. Fresh Host installations default to **Host-only** without requiring Docker; pass `--dev-container=yes` to provision Dev, or attach remote macOS and Linux **Vorteo Nodes** instead (see [Vorteo Nodes](nodes.md)). Existing Dev container installations can migrate conversations to Home and either delete Dev or replace its daemon with a supervised Node in **Settings > System > Nodes**; see [Migrating off legacy Dev containers](#migrating-off-legacy-dev-containers).

Install and upgrade with the one-command installer on the computer that runs Docker:

```sh
curl -fsSL https://github.com/terran-labs/vorteo/releases/latest/download/install.sh | bash
```

It creates the Dev container when you choose one, wraps a container-only installation into the Host architecture without losing its identity, home, workspace or agents, and leaves every later update to the interface. The [README](../README.md#install) has the short version. The sections below describe the container it manages and the lower-level scripts in [`docker/multiplex`](../docker/multiplex/README.md), for repair and inspection. Browser and mobile clients run on their own devices.

## Manual container install

The one-command installer creates the container for you. To build a standalone container by hand, from the repository root:

```sh
./docker/multiplex/install.sh "$HOME/paseo-instance"
```

The image builds for Linux AMD64 or ARM64. On macOS use Docker Desktop; on Windows use Docker's Linux-container backend. The installer needs Bash and Docker Compose, not host Node, Python or Tailscale. Only mount projects the agents should access. The default workspace is an empty private directory; clone projects into `/workspace` from the container.

Installation generates a password and separate random instance name, pins the image to a digest or local image ID, and keeps state outside the checkout. Startup waits for Tailscale enrollment, configures private HTTPS 443, and starts Vorteo as a non-root user with an exact hostname/origin. The daemon binds container loopback; Compose publishes no host ports unless `PASEO_HOST_LOOPBACK_PORT` is set for the [macOS Host extension](execution-installation.md#setup-on-the-host), which publishes the daemon on host `127.0.0.1` only. Existing HTTPS routes are never replaced to claim 443.

If enrollment is interrupted, run `./connect.sh` from the deployment directory. Approve HTTPS in the tailnet administration page if Tailscale requests it; the container logs include the enablement link. Review the complete tailnet policy before admitting other users: permit only intended clients to this node's TCP 443. Keep Funnel disabled. The optional preview broker has its own port requirements.

The installer builds your checkout locally and pins the resulting image ID. No published image or registry account is required. The [Container workflow](../.github/workflows/docker.yml) checks AMD64 and ARM64 builds without publishing images. To reuse a reviewed local or registry image, pass its reference as the installer's second argument.

## Accounts and tools

Connect accounts using [provider configuration](custom-providers.md#multiple-profiles-for-the-same-provider). The bundled Codex and Pi versions are pinned in the Dockerfile. Authentication happens after installation and stays in the persistent home. Different accounts in one container are available to that container's OS user; they are not separate security sandboxes.

From the private deployment directory, run administration commands as `paseo`:

```sh
docker compose exec --user paseo paseo paseo daemon status --json
docker compose exec --user paseo paseo codex login --device-auth
docker compose exec --user paseo paseo gh auth login
docker compose exec --user paseo paseo bash
```

For additional Claude accounts, use **Settings → Providers → Add provider → Claude Code (Claude account)**. Start sign-in, open the browser link, and paste the returned code into the account panel. Each account gets its own configuration directory. New images install Claude Code with the `PASEO_CLAUDE_PACKAGE` build argument (unpinned by default).

For the built-in Claude Code provider, open the container shell above and run `claude auth login`, then `claude auth status`. Open the URL printed by Claude in your browser and follow its prompts. You can also use Vorteo's Terminal, which already runs inside the container. If `claude` is missing, install Claude Code inside the container as `paseo` using the [official installation instructions](https://code.claude.com/docs/en/setup). Signing in on the Docker host does not sign in the container. Return to Claude's provider details and select Refresh after login.

For an additional Codex account configured manually, give its provider a distinct `env.CODEX_HOME` under `/home/paseo`, then supply that same path with `docker compose exec --user paseo -e CODEX_HOME=/home/paseo/ACCOUNT paseo codex login --device-auth`. Existing installations need a coordinated daemon restart after manual provider configuration changes.

New homes enable Vorteo's agent-tool injection for managed workers. Existing configuration is preserved. Use `profileId` for preset launches as described in [agent operation](../skills/paseo/SKILL.md).

Local inference is optional. MTPLX runs natively on a Mac and is reached from Pi over its authenticated endpoint. Merge [the Pi template](../docker/multiplex/pi-models.example.json) into `/home/paseo/.pi/agent/models.json`, set the real model ID and limits, and add `MTPLX_API_KEY` to the deployment `.env`. Recreate the instance during maintenance to apply environment changes. Start with one managed worker; endpoint reachability does not prove model availability or capacity.

## Updates and rollback

On an installation with a Host, update from Settings: an approved update upgrades the Host and the Dev container image. A container-only installation shows the install command on its Updates page instead, because a container cannot install its own Host; run that command once on the Docker computer. The manual image update below is the lower-level reference.

Updates interrupt this instance's tasks. Coordinate a maintenance window and back up its state first. Build your updated checkout from its repository root, then update the deployment:

```sh
docker build --build-arg PASEO_BUILD_COMMIT="$(git rev-parse HEAD)" -f docker/base/Dockerfile -t paseo-multiplex:review .
"$HOME/paseo-instance/update.sh" paseo-multiplex:review
```

The updater retains the previous `.env` as `.env.previous`, checks the new image contract, and replaces only this Compose service. It does not remove orphan containers, delete volumes or automatically roll back a failed update. Use the previous image reference with the same command for an explicit rollback. An image rollback does not reverse data or project edits.

Untouched bundled web assets follow image updates. A separately published web release is preserved; use [instance continuity](instance-continuity.md) to replace it deliberately. Old hashed assets remain available for open clients.

Back up the deployment's `.env`, home, workspace and Tailscale volume while the instance is stopped. Use `docker compose stop paseo` and `docker compose start paseo`; never run two instances against the same home or identity. Do not use `docker compose down -v` on retained state. Keep backups and image receipts private.

## Existing installations

The one-command installer detects existing deployments and adopts them. Do not run `docker/multiplex/install.sh` over an existing deployment. The manual updater requires the new installation marker and intentionally refuses legacy directories. Preserve the current private Compose files, exact home/workspace mounts, Tailscale identity volume, web release and rollback image. Pause optional host recovery before maintenance.

For a reviewed migration, compare the rendered old and new Compose configurations locally, without sharing their credential-bearing output. Map the existing identity volume explicitly, retain mounts, and check that the node's existing HTTPS 443 route points to this daemon. Recreate only after coordinating active tasks and taking a consistent backup. The old hostname-file mount is no longer needed by the new runtime; do not discard its identity volume. Reinstall optional broker tools against the serving container afterward. Record destination acceptance in the [private handoff](host-handoff.md).

## Troubleshooting

Run `docker compose ps` and `docker compose logs --tail=100 paseo` from the private deployment directory. An unhealthy container before enrollment is expected. Enrollment, node approval, HTTPS enablement and an occupied Serve route require administrator action; a timeout does not authorize restarting an active instance.

Use `docker compose exec --user paseo paseo paseo provider diagnostic PROVIDER --json` for provider failures. Check mounted-file ownership if the non-root user cannot access a project. Never recursively change ownership of an existing project tree to fix an unrelated startup error.

Docker must remain running and the host awake. Automated host recovery and agent-managed HTTPS previews are [optional macOS tools](../docker/tailscale/README.md); ordinary Vorteo access does not depend on them. Xcode and the iOS simulator do not run inside this Linux environment.

## Share host project folders

A container cannot open a host folder until it is mounted. `~` in legacy path inputs means the container user's home, not your host home. New hosts advertise a folder browser that distinguishes shared host folders from container home and workspace storage. Host paths entered in that browser resolve through the installation's explicit shares.

From the deployment directory **on the host**, stage a folder:

```sh
./share-folder.sh "$HOME/Documents/MyProject"
```

Review `shared-folders.pending.json`. The command preserves existing shares and stages a bind mount plus matching host-to-container path metadata. Missing source folders are rejected instead of silently creating empty directories. Sharing a parent folder includes its descendants. Shared folders are writable by agents, subject to host filesystem permissions; choose only folders you intend them to modify.

When active tasks can be interrupted, apply the change:

```sh
./share-folder.sh --apply
```

Applying recreates this container. It preserves the existing home, workspace and network identity volumes. The updater includes the active shared-folder configuration in future updates. Keep the generated JSON and its previous version private, beside the deployment's `.env`.

In **Add project**, choose **Open a folder**, **New project folder** or a GitHub clone. Each opens the same folder browser. Shared folders are listed by host path; container storage appears as Container home and Container workspace. Open subfolders, then open the current folder, type a name to create a folder there, or clone into it. You can enter a host path such as `~/Documents/MyProject` after configuring shares; `~` means the host home. Agents still use the container paths. Symlinks leaving a shared root require sharing their targets separately.

For an existing installation, copy `share-folder.sh`, `shared-folders.mjs` and the updated `common.sh` from `docker/multiplex` into the private deployment directory after reviewing local lifecycle customizations. Update the daemon before using the new browser. Older daemons retain their existing path input; the app does not infer host sharing from a path string. Docker Desktop must permit sharing the source folder, and the non-root container user needs directory access. The command does not change ownership or permissions recursively.

## Migrating off legacy Dev containers

Installations created before the Docker-free Host default can move conversations to Home through **Settings > System > Nodes > Migrate & retire...** (backed by the owner-only `/api/installation/owner/dev-environment/change` route in `packages/protocol/src/dev-environment.ts` and `packages/server/src/server/execution-installation/dev-migration.ts`).

1. **Inspect (`inspect-migration`):** Walks the legacy Dev mount without following symlinks, hashes actual file contents (SHA-256 via inherited `dir_fd`) into `sourceDigest`, and reports conversations, journals, uploads, creations, projects, schedules, `.jsonl` provider transcripts, skipped symlinks, skipped non-inert files, and any unreadable entries.
2. **Migrate Data (`migrate-data`):**
   - **Inert-only allowlist:** Copies only `.paseo/` JSON/attachment buckets (`agents`, `agent-journals`, `agent-requests`, `agent-switch-history`, `uploads`, `creations`, `projects`, `schedules`, `message-queues`, `message-queue-attachments`) and `.jsonl` transcripts under `.claude/projects`, `.codex/sessions`, and `.pi/agent/sessions`. Explicitly excludes executable, config, and secret paths (`skill-library`, `.agents`, `.pi/extensions`, `.pi/settings.json`, `local-credential`, `server-id`, daemon keypairs).
   - **Descriptor-bound I/O & conflict detection:** Reads, backs up (timestamped `0700` directory), and writes strictly through inherited `dir_fd` (`O_NOFOLLOW`, `O_CREAT | O_EXCL`, mode `0600`). Existing Host files are SHA-256 compared: identical files skip cleanly; differing files record `conflictsCount` / `conflictPaths` without overwriting.
   - **Project paths.** The most specific project bind mount maps a container path to its Host location. The importer checks the real path against the configured projects folder and refuses worktree paths. It resolves Claude project aliases only to a sibling inside the same account’s projects folder.
   - **Archived history.** The wizard recovers conversations with unavailable folders or missing workspaces as closed, archived records. A thread from a legacy `codex-primary` or `codex-secondary` profile uses the built-in Codex provider and its matching transcript goes into the local Codex archive. Check the account and folder before continuing. Other unknown providers still block the move. The backup retains unsafe workspace definitions, schedules with unavailable folders, queued work, switch history and unreferenced transcripts.
   - **Progress and retries.** The wizard checks the same operation every second. It shows elapsed time, records processed in the current phase and bytes copied when available. Processing includes backup-only items. After a restart, the Host checks for stalls between records so a healthy import can run longer than 15 seconds. After a blocked move, keep Dev stopped. Choose **Re-run data migration** on the Container step, then **Move data to Host**. Each retry preserves the previous receipt, takes a fresh backup and keeps already applied Host conversations. A conflict discards the entire pending import, even if the report counts processed conversations. Direct copies such as uploads can already be present.
   - **Verification.** After a clean move, restart the Host through Installation controls to apply staged records. Check for skipped items before removing Dev. The receipt records source and destination hashes and the backup path.
3. **Destructive Cutover (`remove` or `convert-to-node`):**
   - **Pre-cutover verification (`verifyMigrationReceiptAndBackup`):** Before either `convert-to-node` or `remove` (for readable Dev data or configured container homes), the Host recomputes content SHA-256 across Dev (catching even same-size/same-mtime edits), parses `dev-migration-receipt.json`, and verifies every manifest entry's bytes in both the backup directory and Host destination. Unresolved conflicts, unreadable entries, empty backups, corrupt receipts, or unavailable sources fail closed.
   - **Option A — Delete Dev container (`remove`):** Commits a Docker recovery image (`vorteo-dev-recovery:<containerId>`), removes the container by exact ID (never `-v`), and transitions to `removed`.
   - **Option B: Keep container as a Node (`convert-to-node`):**
     1. Probes container OS/arch (`uname -sm`) and `supervisord.conf`.
     2. Resolves a **version-pinned, SHA-256-verified** Linux Node payload for the Host's exact `package.json` version, either from a pre-staged Host payload directory (`<installRoot>/worker-payloads/<version>`, `<installRoot>/worker-payloads`, `VORTEO_WORKER_PAYLOAD_DIR`, or `<sourceDir>/dist/vorteo-worker`) containing `VERSION`, `SHA256SUMS.txt`, `install-node.sh`, and `vorteo-node-linux-<arch>`, **or** by cross-compiling from `<sourceDir>/tools/vorteo-node` when Go 1.24+ is installed on the Host. Fails closed before touching legacy `paseo` if neither is available.
     3. Stages the payload into the container and runs `install-node.sh --payload-dir ... --version <ver> --sha256 <hex> --profile <profile> [--roots /workspace,/home/paseo] --listen 0.0.0.0:9443 --no-service`.
     4. Captures the durable Docker recovery image (`preserveDevLayer`) **before** modifying `supervisord` or stopping legacy `paseo`.
     5. Stops legacy `paseo` (first call after the start, then a confirmed, fail-closed stop), verifies the migration again, then writes a managed `[program:vorteo-worker]` block into `supervisord.conf`, runs `supervisorctl reread && update`, starts `vorteo-worker`, and verifies `supervisorctl status vorteo-worker` is `RUNNING` both before and after `vorteo-node doctor --live --expect-profile <profile>` (via the `/usr/local/bin/vorteo-worker` compat symlink) confirms matching live `nodeId`, `fingerprint`, and `profile`.
     6. On any failure, removes the worker block, stops the container again (the state it was in before the conversion), restores `supervisord.conf`, and stays retryable with the preserved `recoveryImageId`.
     7. **Legacy service kept off (26.12.15):** conversion works only on a stopped container. Before starting it, the Host copies `supervisord.conf` out with `docker cp`, sets `autostart=false` in the single `[program:paseo]` section, copies it back and verifies it, so the legacy daemon never boots and cannot rewrite conversation records during the conversion. The original is saved under `<stateDir>/dev-conversion/` with a journal and restored exactly after any failed conversion. The recovery image is therefore committed with the legacy service's autostart already off, and after a successful conversion there is no supported way back to the legacy daemon in that container. A config that is a link, is not owned by root, sits on a mount, or has no single `[program:paseo]` section is refused before anything starts.
4. **Receipt:** Transitions to `removed` or `converted` while all primary conversations continue running on Home.

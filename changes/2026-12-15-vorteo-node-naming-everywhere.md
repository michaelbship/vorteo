### Improvements

- Standardize naming on **Vorteo Node** (`vorteo-node`, **Settings > System > Nodes**, **Add node**, Stage 1 **Nodes**, `vorteo node`, `install-node.sh`, `Vorteo Node.app`, and `docs/nodes.md`) across the Go daemon and CLI, Matrix installer banner, macOS menu bar monitor, Host Settings UI, workspace Nodes picker, client, CLI, release workflows, README, and documentation.
- Unify `scripts/vorteo-node/install-node.sh` with the animated Matrix installer, terminal reattach, `--demo` preview, interactive macOS `Vorteo Node.app` menu bar prompt, and compatibility aliases (`vorteo-worker`, `vorteo worker`, `install-worker.sh`, and `vorteo-worker-*` release assets) for existing setups.

### Changed

- Unifying `scripts/vorteo-node/install-node.sh` onto the interactive installer changes three behaviors for direct `install-node.sh` callers: (1) fresh non-interactive installs without `--yes` or an explicit `--profile` now fail closed instead of silently defaulting to `full-user`, (2) non-interactive installs skip building or registering the macOS menu bar app unless `--menu-bar` is passed explicitly, and (3) initialization and service registration now flow through `vorteo-node install`.
- Environment variable precedence flips so `VORTEO_NODE_*` (`VORTEO_NODE_STATE`, `VORTEO_NODE_BIN`, `VORTEO_NODE_VERSION`) takes priority over legacy `VORTEO_WORKER_*` fallbacks.
- Same-version reinstalls now compare the release directory before updating `~/.vorteo-node/previous`, so upgrading a version already installed under `vorteo-worker` to `vorteo-node` preserves the real prior-version rollback target.
- `Vorteo Node.app` migrates the legacy `com.terranlabs.vorteo.worker-menubar` `autoStartInitialized` preference once so users who opted out of login auto-start stay opted out, and `build.sh` retires the legacy login LaunchAgent plist on both `--register-login` and `--launch`. A daemon self-update alone leaves any existing `Vorteo Worker.app` in place (it continues working); lockstep companion updates follow in the menu bar PR.

## Maintenance review

- Scope covers `tools/vorteo-node`, `scripts/vorteo-node`, `scripts/vorteo-release.mjs`, `.github/workflows/vorteo-node-release.yml`, `packages/app`, `packages/client`, `packages/cli`, `packages/server`, `README.md`, and `docs/`.
- Wire compatibility preserved: all JSON wire keys, `nodes.*` RPC names, `vnode1.` pairing tokens, `node-*` release tags, `~/.vorteo-node` state directory, and core daemon service labels (`com.terranlabs.vorteo.node`, `vorteo-node.service`) remain unchanged, and compatibility aliases keep existing commands and URLs working.
- Verified locally: Go `go vet ./...` (darwin + linux/amd64), `go test -count=1 -race ./...` (12/12 packages), `node --test scripts/vorteo-node/install-node.test.mjs scripts/vorteo-release.test.mjs`, throwaway Linux container bootstrap rehearsal matching `dev-migration.ts`, focused `packages/server` and `packages/app` Vitest suites, `npm run lint` (0 warnings, 0 errors), and full workspace typecheck.

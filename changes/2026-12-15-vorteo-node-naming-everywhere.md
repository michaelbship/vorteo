### Improvements

- Standardize naming on **Vorteo Node** (`vorteo-node`, **Settings > System > Nodes**, **Add node**, `vorteo node`, `install-node.sh`, `Vorteo Node.app`, and `docs/nodes.md`) across the Go daemon and CLI, Matrix installer banner, macOS menu bar monitor, Host Settings UI, workspace Nodes picker, CLI, release workflows, README, and documentation.
- Unify `scripts/vorteo-node/install-node.sh` with the animated Matrix installer, terminal reattach, `--demo` preview, and default macOS `Vorteo Node.app` menu bar companion while preserving compatibility aliases (`vorteo-worker`, `vorteo worker`, `install-worker.sh`, and `vorteo-worker-*` release assets) for existing setups.

## Maintenance review

- Scope covers `tools/vorteo-node`, `scripts/vorteo-node`, `scripts/vorteo-release.mjs`, `.github/workflows/vorteo-node-release.yml`, `packages/app`, `packages/cli`, `packages/server`, `README.md`, and `docs/`.
- Wire compatibility preserved: all JSON wire keys, `nodes.*` RPC names, `vnode1.` pairing tokens, and `node-*` release tags remain unchanged, and compatibility aliases keep existing commands and URLs working.
- Verified locally: Go `go vet ./...` (darwin + linux/amd64), `go test -count=1 -race ./...` (12/12 packages), `node --test scripts/vorteo-node/install-node.test.mjs scripts/vorteo-release.test.mjs` (23/23 passed), focused `packages/server` and `packages/app` Vitest suites, `npm run lint` (0 warnings, 0 errors), and full workspace typecheck.

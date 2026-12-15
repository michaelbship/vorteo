### Features

- Add a `Keep machine awake on AC power` preference (`keepAwakeOnAC`, default off) to `vorteo-worker` and the macOS menu bar monitor, backed by a daemon-bound `caffeinate -s -w <pid>` assertion that activates only on AC power and releases cleanly on battery or shutdown.
- Bundle the macOS menu bar companion (`vorteo-worker-menubar-src.tar.gz`) in Worker GitHub Releases and install it by default during `install-worker.sh` on macOS (with interactive `[Y/n]` prompt and `--no-menu-bar` opt-out, auto-enabled at login).
- Add a **Copy command** button, JSON-first auto-fill for Worker name, reachable Tailscale `endpoint`, and `profile`, and inline profile explanations/tooltips to the **Settings > System > Workers > Add worker** pairing flow, and include reachable `endpoint` and `name` in `vorteo-worker link` JSON output.

### Fixes

- Separate local owner queue pause (`localPaused`) from remote Host drain (`draining`) so a linked Host calling `POST /v1/drain` cannot clear a local pause set from the menu bar monitor.
- Polish `Vorteo Worker.app` with the Vorteo monochrome template logo in the menu bar and full-color logo in the popover header, high-contrast dark-amber/emerald Pause/Resume button, equal-height telemetry grid tiles, right-aligned preference switches, default-on login startup for both daemon and monitor, and a Quit confirmation dialog that shuts down both the monitor and background daemon.
- Align `vorteo-worker install` next-step output and `README.md` with the UI button label (**Settings > System > Workers > Add worker**).

## Maintenance review

- Scope covers `tools/vorteo-node`, `scripts/vorteo-node/install-worker.sh`, `.github/workflows/vorteo-node-release.yml`, `packages/app/src/screens/settings/execution-nodes-section.tsx`, and `README.md`.
- Verified: `go vet ./...` (darwin and linux), `go test -count=1 -race ./...` (12/12 packages), `npm run lint` (0 warnings, 0 errors), `node --test scripts/vorteo-node/install-node.test.mjs` (4/4 passed), `packages/app` typecheck, and live end-to-end `install-worker.sh` + `Vorteo Worker.app` install on macOS.

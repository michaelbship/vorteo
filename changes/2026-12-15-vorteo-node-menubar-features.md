### Added

- Add live Host connection status, last-ping age, editable Node nickname (`POST /local/preferences` over the 0600 control socket), and a 30-second Host-side `ExecutionNodeRegistry` heartbeat so linked Nodes stay fresh without creating identity files on Hosts with no Nodes.
- Add a **Vorteo Node** menu bar feature row (local Node only) and screenshot (`docs/images/vorteo-node-menubar.png`) to `README.md`.

### Improvements

- Audit and harden macOS menu bar power and login controls: inspect real macOS AC sleep policy (`pmset -g custom`) and kernel assertions (`pmset -g assertions`) in `vorteo-node` (`/local/status`), add a 2-second timeout to `pmset -g batt`, check `launchctl print-disabled` so System Settings > Login Items overrides are reflected accurately, avoid stopping the running daemon or spawning duplicate menu bar processes when toggling login auto-start, and add a single-instance guard to `Vorteo Node.app`.
- Redesign the `Vorteo Node.app` menu bar panel: remove horizontal dividers, arrange a 2x2 upper telemetry grid (Memory, System Load, Disk, Power), place **Pause Job Queue** between upper telemetry and a full-width internally scrollable **Active / Queued** jobs card showing per-job command, runtime/wait, priority, RSS, CPU time, and Host, add a far-left GitHub repository icon, style footer actions (`Copy hostname`, `Log`, `Restart`, `Quit`) as matching plain text buttons, and keep uniform spacing throughout.

### Fixes

- Keep the battery pause when the macOS power probe (`pmset -g batt`) fails or times out. A failed probe previously read as AC power, released the pause and started queued jobs on battery.
- Report keep-awake honestly: count other processes holding `PreventSystemSleep` or `PreventUserIdleSystemSleep`, read `SleepDisabled`, and show both whether this Node's own assertion is verified and whether the Mac would stay awake anyway. The caption states that keep-awake does not survive closing the lid without an external display.
- **Copy hostname** copies the hostname without the port and prefers a DNS name over an IP address. **Restart** asks for confirmation while jobs are running, and neither **Start** nor **Restart** re-enables a service the owner disabled in launchd.
- Reject invisible formatting characters (bidi overrides, zero-width) in Node nicknames and count the 64-character limit in code points on both sides.

## Maintenance review

- Scope covers `tools/vorteo-node/internal/sys`, `tools/vorteo-node/internal/sched`, `tools/vorteo-node/internal/daemon`, `tools/vorteo-node/macos/VorteoWorkerMenuBar`, `packages/server/src/server/nodes`, `packages/server/src/server/websocket-server.ts`, `README.md`, and `docs/images/vorteo-node-menubar.png`.
- Additive local socket fields (`peers`, `systemPowerPolicy`) and `POST /local/preferences` (`name`, `pauseOnBattery`, `keepAwakeOnAC` only) are reachable strictly over the `0600` Unix socket inside the `0700` state dir; no wire protocol schemas or remote RPCs changed, and nothing on the local socket can modify `updatePublicKey`, `updateManifestURL`, `allowHostUpdates`, `profile`, or `allowedRoots`.
- Verified locally: Go `go vet ./...` (darwin + linux/amd64), `go test -count=1 -race ./...` (12/12 packages), `swiftc -typecheck` on all menu bar Swift sources, `packages/server` `hardening.test.ts` (including heartbeat tick test), `npm run lint` (0/0), full workspace `typecheck`, and live M5 `pmset -g assertions` / `pmset -g custom` / `launchctl print` audit verification.

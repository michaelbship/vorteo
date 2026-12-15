### Features

- Add Host-initiated signed Worker self-updates: `POST /v1/update` and `POST /local/update` on `vorteo-worker`, compiled-in Ed25519 release public key injection in `.github/workflows/vorteo-node-release.yml` (failing fast if `VORTEO_NODE_RELEASE_KEY` is invalid), Host `nodes.update.request` / `nodes.update.response` RPC gated on `features.executionNodeUpdate`, `vorteo worker update <id>` CLI command, a confirmed **Update** button in **Settings > System > Workers**, and an `Updating` status pill in the macOS menu bar companion.
- Run post-restart health verification and rollback outside the restarting daemon process: before swapping `<stateDir>/current`, the daemon drains active jobs using an isolated `updateDraining` flag (aborting without restart if jobs remain after 60 seconds), persists `pending-update.json`, and launches the previous known-good binary in a separate `launchd` job or `systemd-run` transient unit (`update confirm`). That helper restarts the service, probes live `control.sock` (`/local/status`) and self-pinned mTLS `/v1/health` for exact target version and identity, reports the verified outcome to the live daemon's audit log, and atomically rolls back on failure.
- Enforce strict Worker policy on remote updates: `scoped-user` refuses by default (`allowHostUpdates: false`), `full-user` honors `allowHostUpdates`, remote callers cannot override the Worker's configured release channel, and non-dry-run updates require a registered OS service running from `<stateDir>/current`.

### Improvements

- Cache `tailscale status --json` and `tailscale ip -4` probes in `tools/vorteo-node/internal/sys` for 60 seconds (5-second negative TTL on timeout/failure) without holding the mutex across subprocess execution, bounded by a 1.5-second context timeout.
- Batch macOS `CGO_ENABLED=0` process-group memory and CPU sampling into a single `/bin/ps -eo pgid=,rss=,time=` invocation instead of spawning `ps` per child PID.

## Maintenance review

- Scope covers `tools/vorteo-node`, `.github/workflows/vorteo-node-release.yml`, `packages/protocol`, `packages/server`, `packages/client`, `packages/cli`, `packages/app/src/screens/settings/execution-nodes-section.tsx`, and `docs/workers.md`.
- Wire compatibility preserved: `features.executionNodeUpdate`, `updateState`, and `updateError` are optional additive fields annotated with `COMPAT(executionNodeUpdate)` per `docs/protocol-compatibility.md`.
- Verified locally: Go `go vet ./...` (darwin + linux/amd64), `CGO_ENABLED=0 go test -count=1 ./...` (12/12 packages), `go test -count=1 -race ./...` (12/12 packages), real macOS `launchd` self-restart and crashing-binary rollback end-to-end test on M5, `packages/server` node + authorization tests, `packages/protocol` tests, `npm run lint`, and full workspace typecheck.

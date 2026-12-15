### Features

- Add Host-initiated signed Worker self-updates: `POST /v1/update` and `POST /local/update` on `vorteo-worker`, compiled-in Ed25519 release public key injection in `.github/workflows/vorteo-node-release.yml`, Host `nodes.update.request` / `nodes.update.response` RPC, `vorteo worker update <id>` CLI command, an **Update** button in **Settings > System > Workers**, and an `Updating` status pill in the macOS menu bar companion.
- Enforce local Worker policy and cryptographic verification on remote update requests: `scoped-user` Workers refuse Host-initiated updates by default, `full-user` Workers honor `allowHostUpdates`, manifest URLs are restricted to allowlisted `node-*` GitHub Releases (or an explicitly configured URL), Ed25519 signatures and SHA-256 checksums are verified before swapping, active jobs drain before restart, and failed post-restart health checks trigger automatic rollback within 60 seconds.

### Improvements

- Cache `tailscale status --json` and `tailscale ip -4` probes in `tools/vorteo-node/internal/sys` for 60 seconds with a 1.5-second subprocess timeout so frequent menu bar polling of `/local/status` never spawns unbounded Tailscale CLI processes.
- Batch macOS `CGO_ENABLED=0` process-group memory and CPU sampling into a single `/bin/ps -eo pgid=,rss=,time=` invocation instead of spawning `ps` per child PID.

## Maintenance review

- Scope covers `tools/vorteo-node`, `.github/workflows/vorteo-node-release.yml`, `packages/protocol`, `packages/server`, `packages/client`, `packages/cli`, and `packages/app/src/screens/settings/execution-nodes-section.tsx`.
- Wire compatibility preserved: `updateState` and `updateError` are optional additive fields on `NodeInfo` / `NodeSummary`, and existing linked `full-user` peers with `drain` capability remain compatible alongside the new default `self_update` grant.
- Verified locally: Go `go vet ./...` (darwin + linux/amd64), `CGO_ENABLED=0 go test -count=1 ./...` (12/12 packages), `go test -count=1 -race ./...` (12/12 packages), `packages/server` node integration/agent-tools/hardening/authorization tests (48/48 passed), `packages/protocol` tests (1045/1045 passed), `npm run lint` (0 warnings, 0 errors), workspace typecheck, and `Vorteo Worker.app` Swift build.

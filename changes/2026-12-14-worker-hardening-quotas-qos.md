### Improvements

- Harden `vorteo-worker` (`tools/vorteo-node`) multi-tenant isolation and QoS:
  - Scope `GET /v1/audit/events` strictly to the calling tenant in `multi-tenant-system` unless explicitly granted `audit:all`, and require `drain` capability on `POST /v1/drain` (`--admin` on `vorteo-worker link`).
  - Add Tier 1 daemon-level storage guardrails: machine-wide OS free-disk floor (`--min-free-disk`) with 5-second runaway-job termination (`exec.disk_floor_kill`), and per-tenant soft storage quotas (`--max-storage`) enforced with HTTP `507 Insufficient Storage` across `exec`, `fs` mutations, and `transfer` pushes, surfaced in `GET /v1/status`.
  - Preserve/steer `TMPDIR` inside child environments (`$HOME/.tmp` in `multi-tenant-system`) so build temporaries stay inside quota-enforced volumes.
  - Add `--group`, `--home`, and `--tmpdir` fields to `vorteo-worker service` (macOS LaunchDaemon and Linux systemd) and graceful headless-SSH guidance in `scripts/vorteo-node/install-node.sh`.
  - Fix `pressure.sock` TTL expiry to release `extReservedMiB` alongside pressure level and read native kernel VM pressure (macOS `kern.memorystatus_vm_pressure_level` and Linux PSI `/proc/pressure/memory`).
  - Replace `SIGSTOP`-first throttling with floor-only `nice` + OS efficiency demotion for non-restartable jobs (reserving `SIGSTOP` strictly for `restartable: true` jobs) so live builds and sockets never deadlock.
  - Add privacy-preserving `queuePosition`, `tenantQueuePosition`, `queuedAheadMemMiB`, advisory `estimatedSec`/`estimatedRemainingSec`, and a fixed `[64]`-entry rolling `queueStats` summary (`completed1h`, `memGiBCompleted1h`, `medianRunSec24h`, `p90RunSec24h`) to Wire v1 `JobSnapshot` and `GET /v1/status` (additive optional fields in Go and `packages/protocol/src/nodes.ts`).

## Maintenance review

Additive Wire v1 hardening and Tier 1 storage guardrails for `vorteo-worker` plus optional additive schema fields in `packages/protocol/src/nodes.ts`. Verified with `go test -count=1 -race ./...` across all 10 Go packages, `linux/arm64` and `linux/amd64` static cross-builds, `scripts/vorteo-node/install-node.test.mjs`, and Host node server tests. README overview and onboarding are unchanged; `docs/workers.md` follow-up awaits PR #1026 merge per Builds batching guidance.

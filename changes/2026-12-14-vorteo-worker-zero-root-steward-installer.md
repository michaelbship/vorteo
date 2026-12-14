### Improvements

- Simplify `vorteo-worker` to a zero-root single-user architecture by removing the `multi-tenant-system` profile, root UID/GID privilege dropping, `_fs-helper`, and the cross-user DRF WAL ledger while keeping `full-user` and `scoped-user` (`os.OpenRoot`) profiles and multi-Host `peers.json`.
- Add the optional `HostGovernor` interface (`internal/governor/`) with `--governor steward` to read `/Library/Steward/run/guard/host.json` for shared RAM/disk/AI headroom and wrap `>= 4 GiB` jobs through `steward-run` with zero third-party Go dependencies.
- Unify `vorteo-worker` naming across the Go CLI (`cmd/vorteo-worker` + `cmd/vorteo-node` alias), Host pairing command (`vorteo-worker link`), Settings UI, CLI help, docs, and CI workflow (passing `--latest=false` on `node-*` releases so Worker releases never displace `/releases/latest/download/install.sh`).
- Add the unified Vorteo Worker CLI installer (`install-worker.sh` and `vorteo-worker install`) featuring the animated Matrix collider banner, integrated `--help`, `--demo` preview, interactive and agent-mode (`VORTEO_QUESTIONS_BEGIN`, exit `3`) flows, automatic Steward detection, and identity-preserving in-place upgrades.

## Maintenance review

Removes custom root privilege-dropping code, `_fs-helper` IPC, and the cross-user WAL ledger from `tools/vorteo-node`, reducing the daemon's trusted computing base while preserving Wire v1 compatibility (`SAN=DNS:vorteo-node`, `vorteo-node-audit-v1\0`, `nodes.*` RPCs, `vnode1.` pairing tokens, and `vorteo-node` / `install-node.sh` compatibility aliases). Adds optional `telemetry.governor` in `@getpaseo/protocol` and updates `docs/workers.md` to match shipped behavior.

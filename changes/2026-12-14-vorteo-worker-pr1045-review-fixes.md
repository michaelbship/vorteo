### Fixes

- Fail closed in `vorteo-worker install`, `install-worker.sh`, and `install-node.sh` whenever an existing Worker state directory cannot be opened (such as legacy `multi-tenant-system`, permissive permissions, or corrupt peer files), preserving `config.json` and the existing `current` symlink untouched while recording `previous` on valid upgrades.
- Separate Steward governor memory accounting from `pressure.sock` reservations so the 4-rung pressure ladder steps down cleanly while Steward reports external memory, clear governor state when `host.json` is stale or missing `updated_at`, and subtract both other users' build RAM and `pressure.sock` reservations in `buildPoolMemLocked`.
- Keep the legacy `vorteo-node <ver>` compatibility token inside `vorteo-worker version` output so older Workers self-updating via `vorteo-node update apply` pass health verification without rolling back.
- Harden installer behavior: fail closed on non-TTY installs without `--yes` or `--profile`, require `--sha256` on plain `http://` `--payload-url`, wait for macOS `launchctl bootout` before `bootstrap`, run `systemctl --user restart` on Linux upgrades, verify the live serving version matches the installed binary, and remove stale `_fs-helper` and mutable `main` curl-pipe references in `docs/workers.md`.

## Maintenance review

Closes all three review blockers and follow-up hardening items identified on PR #1045 with dedicated regression tests across `internal/cli`, `internal/sched`, `internal/governor`, and `scripts/vorteo-node/install-node.test.mjs`.

### Fixes

- Refresh the installed native preview broker consumer files and `~/.config/paseo-preview/AGENTS.md` automatically under `https-broker.lock` across in-app release/source upgrades, CLI `upgrade`, Lab self-updates, and Host source updates: validates syntax and candidate `host_config.load()` before acquiring the lock, backs up every file (including `.vorteo-consumer-version.json`) before replacing any, registers each target for rollback before writing and handles `BaseException` / `SIGTERM` with honest incomplete-rollback reporting, tightens user-owned `<root>/backups` permissions, fails closed on unreadable coordinator configs, refuses cross-installation overwrites or version downgrades (surfacing explicit skip summaries), and skips symlinked `~/.config` dotfile directories without failing the broker refresh.
- Refresh the Host `installation-maintenance` skill (preserving a `.previous` backup and preferring public origins over local loopback) across all Host upgrade paths, run Lab companion refresh asynchronously after `hostServiceRestartedAt` is persisted using the configured Node path (logging failures at warn and surfacing them in the Host step detail), isolate `writeSystemSource` errors in `hostRelease`, separate publisher error reporting for companions vs the `vorteo` shim, exclude upgraded Host releases from Time Machine, keep `~/.local/bin/vorteo` synced on Lab self-updates, and point fresh `install.sh` shims at `host-current`.
- Detect same-version Host release directory swaps in the Session Host using canonical realpath and `(dev, ino)` directory identity (safe on case-insensitive volumes) so Lab self-updates and commit-level Host updates trigger idle upgrade exits, and allow installer-layout Hosts (`deployment.hostReleaseLink`) to use session host jobs and release selection guards without `sourceUpdates`.

### Known limitations

- A preview broker installed by hand from newer source has no `.vorteo-consumer-version.json` marker and can be downgraded until the first automated refresh writes one.
- A release version string that does not match `N.N.N` fails open on downgrade comparison.
- A Lab rollback to an older release leaves newer preview broker scripts in place rather than downgrading them.

## Maintenance review

Closes Host-side bundled-companion upgrade drift across all Host upgrade paths with full backup-before-replace, fail-closed pin checks, installation ownership and downgrade guards, and non-blocking post-save Lab execution. Wire schemas and pinned `previewBroker` / `previewBrokerDeployment` contracts remain unchanged; no legacy Dev container automation is added; README overview and onboarding are unchanged.

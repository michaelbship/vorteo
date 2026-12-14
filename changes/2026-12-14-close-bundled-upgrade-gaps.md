### Fixes

- Refresh the installed native preview broker consumer files and `~/.config/paseo-preview/AGENTS.md` automatically under `https-broker.lock` (preserving `host-config.json`, ledgers, tailnet policy pins, and pinned coordinator `previewBroker` configs, with per-run backups and rollback on failure) across in-app release/source upgrades, CLI `upgrade`, Lab self-updates, and Host source updates.
- Refresh the Host `installation-maintenance` skill (preserving a `.previous` backup) across all Host upgrade paths, update the Host System project source pointer during in-app Host upgrades, exclude upgraded Host releases from Time Machine, keep `~/.local/bin/vorteo` synced on Lab self-updates, and point fresh `install.sh` shims at `host-current`.
- Detect same-version Host release directory swaps in the Session Host so Lab self-updates and commit-level Host updates trigger idle upgrade exits, and allow installer-layout Hosts (`deployment.hostReleaseLink`) to use session host jobs and release selection guards without `sourceUpdates`.

## Maintenance review

Closes Host-side bundled-companion upgrade drift across all Host upgrade paths while keeping wire schemas unchanged and preserving pinned `previewBroker` / `previewBrokerDeployment` contracts. No legacy Dev container automation is added; README overview and onboarding are unchanged.

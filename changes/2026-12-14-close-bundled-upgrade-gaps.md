### Fixes

- Refresh installed native and container preview broker consumers (under `https-broker.lock`, preserving configs, ledgers and pins), container `host-recovery.py`, and Dev persistent-home `paseo-preview` helpers automatically during Host upgrades across in-app release/source upgrades, CLI `upgrade`, Lab self-updates, and Host source updates.
- Refresh the Host `installation-maintenance` skill across all Host upgrade paths, refresh the Dev guest client and skill during in-app Dev upgrades, update the Host System project source pointer during in-app Host upgrades, exclude upgraded Host releases from Time Machine, and point fresh `install.sh` `~/.local/bin/vorteo` shims at `host-current`.
- Track `docker/gate` in Dev image upgrade inputs, include `compose.yaml` in refreshed deployment scripts, and rebuild, apply, and roll back the gate image alongside the Dev image on gate-mode upgrades.
- Detect same-version Host release directory swaps in the Session Host so Lab self-updates and commit-level Host updates trigger idle upgrade exits, and allow installer-layout Hosts (`deployment.hostReleaseLink`) to use session host jobs and release selection guards without `sourceUpdates`.

## Maintenance review

Closes bundled-companion upgrade drift across all four installation upgrade paths while preserving existing wire schemas, coordinator rollback compatibility (extra gate-image fields stay outside the strict upgrade `private` object), and pinned `previewBroker` / `previewBrokerDeployment` contracts. README overview and onboarding are unchanged.

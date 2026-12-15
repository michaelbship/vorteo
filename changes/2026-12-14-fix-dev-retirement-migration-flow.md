### Fixes

- Discover legacy Dev container data from the identified container's `/home/paseo` Docker bind mount when `deployment.containerHome` and `deployment.containerDirectory` are absent on adopted installations, and reuse a persistent descriptor-bound I/O helper so large Dev inventories inspect, migrate, and verify quickly.
- Merge singleton `projects/projects.json`, `projects/workspaces.json`, and `projects/workspace-labels.json` registries cleanly into Host without duplicating Dev system entries or failing with false file conflicts, and read `projects-folder.json`'s canonical `root` key when remapping container paths.
- Handle adopted installations whose pre-adoption `admission.json` still references a prior `configurationFile` when active `coordinator.json` pins match, and verify Compose-recreated Dev containers via labels, `/home/paseo` bind mount, and `server-id` when the originally pinned container no longer exists.
- Surface an actionable conflict when a running Dev container's daemon endpoint is unreachable during idle-hold verification, hide Step 2's Skip action whenever Dev files exist, auto-rescan stale `unavailable` inventories, and keep the migration wizard on Step 3 with a Retry removal action instead of falsely advancing to Done while removal is pending.

## Maintenance review

- Fixes legacy Dev container retirement reliability in `packages/server/src/server/execution-installation/` and `packages/app/src/screens/settings/`; the Vorteo customizations inventory and wire protocol schemas are unchanged.

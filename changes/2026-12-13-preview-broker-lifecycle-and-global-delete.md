### Fixes

- Decoupled preview broker active route capacity (default 32) from settled stopped reservations (default 64 with 72h TTL and LRU reclamation), auto-reclaimed archived-workspace reservations after a 60s grace window, bounded stop-replay tombstones to 24h, and added a 24h cross-workspace port cooldown on retired ports.
- Wired single-row and batch Live previews deletion and workspace archival to retire real broker reservations (`mode: "retire"`, gated by `features.previewRetire`), and surfaced broker capacity and orphaned archived-workspace reservations in `preview-status.json` and the global Live previews sidebar.
- Added capability-gated global owner artifact deletion (`scope: "global"` behind `features.previewsGlobalDelete`, plus unloaded/deleted authoring-thread fallback) so deleting old previews from the global Live previews sidebar never fails with "That artifact is not in this workspace." while agent MCP tools and per-thread cards remain workspace-scoped.

## Maintenance review

Updated `docs/protocol-compatibility.md`, `docs/preview-broker-maintenance.md`, and the preview broker and previews gallery entries in `docs/vorteo-customizations.md`. New wire fields and modes (`features.previewRetire`, `features.previewsGlobalDelete`, `mode: "retire"`, `scope: "global"`, optional `versionId` on `removeLineage`, and optional `brokerCapacity`/`orphanedReservations` on `previews.list.response`) are optional and capability-gated for backward compatibility. README overview and onboarding are unchanged.

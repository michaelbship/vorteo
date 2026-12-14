### Security & Fixes

- Required per-request authenticated owner authority (`mobile`/`browser` client, `principalId === "owner"`, and password socket credential) for global `previews.action.request` deletes and unloaded-author cross-scope fallback, and required `versionId` and `lineage` to agree before deleting a lineage.
- Gated `previewRetire` and broker retirement on positive broker consumer support (`capabilities.retire: true` in fresh `preview-status.json`), waited for terminal `"retired"` confirmation (`outcome: "retired"`) before removing rows or artifact metadata in both the UI and workspace archive, and preserved broker-backed, unretired, or unknown rows on unavailable channels, stale snapshots, status/origin disagreement, unreadable origin inventories, failures, or older consumers while keeping demonstrably standalone URL cleanup and deletion usable.

## Maintenance review

Updated `docs/protocol-compatibility.md` and `docs/vorteo-customizations.md` with the owner-authority enforcement, `versionId`/`lineage` validation, positive `capabilities.retire` consumer gating, `brokerSupportsRetire`, and terminal `outcome` confirmation on `workspace.script.restart_preview.response`. All new wire fields remain optional and backward-compatible. README overview and onboarding are unchanged.

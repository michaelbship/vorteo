### Fixes

- Resolved cross-feature composition seams across `AgentManager.startQueuedMessage`, `agent-response-loop` (gating `toolAccess: "none"` in `leanMetadataConfig` on strict repository isolation so custom-arg Claude Rename fallbacks remain intact), non-English profile-switch locale keys, test stubs, and lint/format gates on `26.12.1302`.

## Maintenance review

This commit reconciles merge seams across composed feature branches without changing protocol wire contracts, persisted schemas, or customizations inventory.

- New app threads open on the last-used profile (respecting the "New threads open on" subscription vs. overall preference) or, on a brand-new installation, on the first non-gateway subscription account in the owner's account order.
- Drafts carry `accountChosenByOwner` only when the owner explicitly picks an account or keeps a standing pay-per-use gateway choice, letting model-first profile routing pick the best eligible account otherwise and refusing unavailable pressed accounts by name.

## Maintenance review

- Scope: app composer, draft preferences, last-used profile store, and new-thread startup wiring for model-first profile routing.
- Compatibility: version-1 last-used profile storage remains forward- and backward-compatible via optional `overallAccount` field; older clients continue working unchanged.

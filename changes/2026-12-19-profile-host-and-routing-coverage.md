### Fixes

- Clear the Home-off preference from direct chat-only launches along with the Node bindings they already drop.
- Clear inherited Node access when a worker with no explicit launch selection reopens after its sharing ancestor was deleted.

## Maintenance review

- Extended the existing tests for older-Host capability, reconnect, installation revisions and aliases, chat-only Codex tool restrictions, and saved-profile routing.
- Verified that the client sends both routed-switch fields to a capable Host. Frozen team workers and confirmed leads keep their pinned settings, and a helper naming an incompatible provider is refused before account order is read.
- Moved the draft picker’s existing Node-access check into profile materialization, before building the older-Host payload. Added a focused case that verifies restricted drafts are refused and plain drafts can still use the fallback.
- Added one Node-sharing case that first reproduced the retained access, then verified the reopened worker is refused by the Node status tool.
- Documented when profile lookup falls back to the library and how to pass a saved profile to the schedule tool.

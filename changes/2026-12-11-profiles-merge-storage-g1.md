### Fixes

- Brings in the storage fix for reviewer G1: a model the owner pinned stays pinned in the profile list even when it equals the group's default model. A profile [Opus, Sonnet] with the group default Opus keeps both, so the daemon routes it with Opus first.

### Known limitations

- None new here; see the storage change note (pins already stripped before this fix stay inherit).

### Tests

- The route check on the merged tree, then the final upgrade-and-rollback gate, whose routing case checks that Planner [sonnet, haiku] (group default sonnet) keeps both models at the daemon after a save and after a coordinator restart.

## Maintenance review

Merge of the storage worker's storage change. Nothing new is stored in shared-settings state or the daemon config.

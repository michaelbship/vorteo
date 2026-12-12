### Fixes

- Brings in the storage fix: a list profile whose own workflow names no model stays "inherit" in the list instead of taking the group's default model. The daemon now receives it as having no model, so a new thread on it is not routed by the account order; only the money rule applies (an unpicked gateway waits).

### Known limitations

- None new here; see the storage change note (`profile-pin-equal-to-default-stored-as-inherit` updated).

### Tests

- The route check on the merged tree (exact-tree typecheck, account order's and the gateway's server tests, every profiles server suite including storage, protocol), then the final upgrade-and-rollback gate with its no-model case.

## Maintenance review

Merge of the storage worker's protocol and storage change. Nothing new is stored in shared-settings state or the daemon config.

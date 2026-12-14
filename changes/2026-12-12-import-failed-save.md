### Fixes

- A failed first save unloads the imported thread and releases its provider session. The daemon tries to remove both the thread record and timeline so a partial save does not block another import.

## Maintenance review

The workspace inventory now covers import rollback. The agent manager discards retained state and tool policy, attempts each storage cleanup independently, and reports the original import error. Existing storage and protocol formats and the README overview and onboarding are unchanged.

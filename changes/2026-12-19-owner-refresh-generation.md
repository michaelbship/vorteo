### Fixes

- A background check that answers after the owner locks and unlocks again no longer swallows the new session's refresh: Installation controls load fresh details for the new session.

## Maintenance review

Scope is `runRefresh` in `packages/app/src/execution-installation/panel-model.ts`: after its reads, a refresh from an ended session returns before it can clear the queued full refresh or mark details stale, so the queued refresh runs. It fixes a regression from the earlier change that lets a promoted read answer queued refreshes, found by the edge-case reviewer's check; a focused test failed before the fix. The idle-clock test now moves the wall clock back while elapsed time passes. No inventory change: the behaviour matches the existing review line. README overview and onboarding are unchanged.

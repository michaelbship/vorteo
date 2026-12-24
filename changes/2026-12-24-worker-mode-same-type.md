### Fixes

- A thread that starts a worker by provider and model, without naming a mode, no longer fails when the worker is placed on another of your accounts for the same provider. The worker takes the thread's mode, as it does on the thread's own account.

## Maintenance review

`ProviderSnapshotManager.resolveCreateConfig` now presents a parent on another account of the same provider type as a parent on the target account, so the existing rule inherits its mode. When the target account reports its modes, it does so only if that mode is among them; when it reports none, the mode is still inherited, so the worker never falls to a looser default. A profile that sets its own mode still decides the worker's mode; other provider types still need an explicit mode or an unattended one. Claude's own mode list does not mark bypass as unattended, which is why the existing bridge between providers did not cover it. No wire change. README is unchanged.

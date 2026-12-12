### Fixes

- Sub-agents of a thread you had opened could vanish from the sidebar: once the thread was read, the daemon held its sub-agents but answered an empty list to any later listing until the thread was loaded again, so another window or a reconnected one showed none. The daemon now answers the sub-agents it holds for such a thread, without loading it or reading its history again.

## Maintenance review

Scope: the daemon's answer to a provider sub-agent listing for a thread that is not loaded; wire formats are unchanged. The feature inventory, README overview and onboarding are unchanged.

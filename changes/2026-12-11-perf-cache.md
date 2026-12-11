### Fixes

- The app's local conversation cache kept a second copy of every cached row in memory, up to 32 MiB, and when a save went over its size limit it discarded everything cached for a host, including the one being saved, so the next load started cold. It now keeps only each row's size and fingerprint in memory, and when full it drops the least recently saved chat histories first, keeping every host's agent, workspace and project lists.

## Maintenance review

App replica cache only (`runtime/replica-cache/index.ts`), with no wire, schema or stored-format change; a whole host is still cleared when its lists alone cannot fit. The feature inventory, README overview and onboarding are unchanged.

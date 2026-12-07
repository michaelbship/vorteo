### Fixes

- The Artifacts card no longer disappears after the daemon restarts. A thread the daemon had not loaded yet got an empty artifact list, so its card stayed hidden.

## Maintenance review

Fixes workspace scoping of the Previews gallery for threads the daemon has not loaded since it started: the daemon now reads the thread's workspace from its saved record, so the list is the same before and after the thread loads. The previews gallery guide and the inventory's Previews gallery entry say so. A bootstrap smoke test restarts a daemon with a stored artifact and asks for an unloaded thread's list. README overview and onboarding are unchanged.

### Fixes

- The reused executable lookups and version checks could report stale answers: a check made just after an upgrade could share a check of the old version still running, a CLI that appeared behind an existing bin symlink stayed "not found" for up to a minute, setting the clock back stretched the rechecks, and agent start's Claude Code version gate never rechecked a version-manager shim, so a newer model the catalog offered failed to start until the daemon restarted. A check now shares only a run that saw the same executable, PATH lookups also track each searched `dir/name`, rechecks use a monotonic clock, version output is keyed on the environment the child actually gets, and the start gate reuses the catalog's version output and no longer keeps a failed check. The measured process count for the provider refresh pattern is unchanged.

## Maintenance review

Daemon executable resolution, version-output reuse and the Claude start gate only, with no wire, settings or diagnostic-report change; the feature inventory, README overview and onboarding are unchanged.

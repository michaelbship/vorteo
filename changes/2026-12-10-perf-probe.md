### Fixes

- The daemon ran `which` and `<provider> --version` for every provider snapshot read and every forced provider refresh, about 8,200 short-lived processes an hour in a typical pattern. It now reuses each answer while the executable file and the PATH directories are unchanged, with a five-minute (version) and one-minute (PATH lookup) recheck, so the same pattern starts about 160. An install, upgrade or removal is still seen on the next check.

## Maintenance review

Daemon executable resolution and version probes only, with no wire, settings or diagnostic-report change; the feature inventory, README overview and onboarding are unchanged.

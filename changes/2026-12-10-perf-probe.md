### Fixes

- The daemon ran `which` and `<provider> --version` for every provider snapshot read and every forced provider refresh, about 8,200 short-lived processes an hour in a typical pattern. It now reuses each answer while the executable file and the PATH directories are unchanged, with one-minute (version output and PATH lookup) and five-minute (executable probe) rechecks, so the same pattern starts about 200. A change to the executable file or to the PATH directories, such as an install, upgrade or removal of the binary itself, is still seen on the next check; an upgrade that leaves that file as it is, such as one behind an interpreter command or a version-manager shim, waits for the recheck.

## Maintenance review

Daemon executable resolution and version probes only, with no wire, settings or diagnostic-report change; the feature inventory, README overview and onboarding are unchanged.

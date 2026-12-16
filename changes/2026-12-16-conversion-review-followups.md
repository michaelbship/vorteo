### Fixes

- The installer's inspection and refusals no longer print values that could be secrets. Environment variables are named, with values only for a short list of path variables; a variable that differs between a loaded job and its file is named, not shown; arguments are printed only when each is a path or a bare flag.
- An upgrade says when the installation has a Dev the installer did not make: the plan and the finishing message state that Dev stays exactly as it is, and `vorteo status` keeps listing it, marked unmanaged.
- Dev repair on an installation without Host source updates answers that it is unavailable, with the reason, instead of failing with a setup error.
- Taking a conversion back loads the session host job only when it was loaded before, checks the session host file and the durable sessions setting for changes before removing them, and confirms with launchd that every job it started is still loaded, loading again one whose stop had not finished.
- The conversion moves the session host's folder of socket, lock and session records into the attempt's backups, and refuses while a session host request is still open in the coordinator's queue.
- The installer waits 45 seconds for a stopped service, past the 30 seconds its definitions give launchd.
- The refusals for a non-launchd installation and for a coordinator running a plan-pinned configuration say what the owner can do.

## Maintenance review

Follow-ups from the review of the conversion that ran on a production installation: `scripts/installer/source-update-conversion.mjs`, `scripts/installer/upgrade.mjs`, `scripts/installer/dev-participation.mjs`, the status listing in `scripts/installer/apply.mjs`, and one guard in `packages/server/src/server/execution-installation/source-updates.ts`. Installer-made installations change only in the longer stop wait. `docs/execution-installation.md` is updated under Upgrades with the installer; the README is unchanged. Tests extend the fixture of the reported installation in `scripts/installer/upgrade.test.mjs`. The Dev repair guard is covered in `dev-source-repair.test.ts`. None of this has run against a real launchd service.

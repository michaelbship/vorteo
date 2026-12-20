### Fixes

- Keep Lab `live/main` aligned with `origin/main` by fast-forwarding `live-dev promote` and `live-dev sync`, automatically realigning diverged commit hashes onto `origin/main` with a `refs/vorteo/live-sync-backups/` safety ref when every file change is already present on `origin/main`, and accepting tree-contained diverged revisions in Lab self-update containment checks.

## Maintenance review

Updated the Live dev mode entry in `docs/vorteo-customizations.md` and `docs/live-dev-mode.md` to record fast-forward promotion and sync, backup-protected realignment when diverged `live/main` changes are already on `origin/main`, and tree-containment verification in Lab self-updates. The root README overview and onboarding are unchanged.

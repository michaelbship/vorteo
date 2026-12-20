### Fixes

- Keep Lab `live/main` aligned with `origin/main` by fast-forwarding `live-dev sync` when behind `origin/main`, automatically realigning diverged commit hashes onto `origin/main` with a `refs/vorteo/live-sync-backups/` safety ref when every file change is already present on `origin/main` (while preserving the `--no-ff` pre-commit hook gate on `live-dev promote`), and accepting tree-contained diverged revisions in Lab self-update containment checks.

## Maintenance review

Updated the Live dev mode entry in `docs/vorteo-customizations.md` and `docs/live-dev-mode.md` to record fast-forward sync, backup-protected realignment when diverged `live/main` changes are already on `origin/main`, the preserved `--no-ff` pre-commit hook gate on `live-dev promote`, and tree-containment verification in Lab self-updates. The root README overview and onboarding are unchanged.

### Fixes

- An Undo of a tidy waits for the Host's answer, any name on its way and a folder set-up in progress. It puts back the names the tidy wrote and keeps the last-tidy record until the Host has answered the restore. A tidy that folded nothing shows its report without an Undo, and a report reaches a new toast when the tidy toast is gone.
- A tidy never overwrites a thread's name the owner changed while the Host was answering.
- Only one tidy or Undo runs at a time, and every folder list shares that count, so a second list cannot start a tidy while the first is settling.

## Maintenance review

`list/tidy-run.ts` holds the tidy run behind ports (`createTidyRunner`), with one module-wide count of runs. The inventory is updated with the tidy readiness change. README overview and onboarding are unchanged because the folder sidebar is not mounted yet.

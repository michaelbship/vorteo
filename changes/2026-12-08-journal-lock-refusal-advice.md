### Improvements

- The refusal for an unenforced installation journal lock now says to update with the installer command, since installation controls need the journal.

## Maintenance review

Wording and test precision only. The platform gate test in `coordinator-bootstrap-journal-lock.test.ts` now asserts exactly two helper starts for a new folder's first two transactions off macOS. README overview and onboarding are unchanged.

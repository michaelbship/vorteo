### Fixes

- Brings in the app follow-up's first commit: real-door tests for the owner's account pick (S3) and for "Edit details" (S9). "Edit details" now writes only the profile-wide fields the owner changed, so a save no longer pins a default the profile did not have.

### Known limitations

- None new. The gateway press fix and the "remembered" and "workspace default" account flags follow as their own commits.

### Tests

- The combined check runs every app test the profiles work added or changed, each browser file on its own call, with the account order's and the gateway's tests, the profiles server suites and the strict first-session demo.

## Maintenance review

Merge of app-only changes (product, tests, test stubs and a stub generator script). Nothing new is stored in shared-settings state or the daemon config.

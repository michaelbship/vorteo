### Fixes

- A new thread from the owner's app on a profile no longer waits with "no account offers it" just after the daemon starts, or in a folder whose accounts haven't been read yet. The launch waits for the catalogs of the accounts the profile can use, up to 10 seconds shared with the usage reading it may need. If an account is still loading after that, the thread starts on the account the app named, as before profiles, and the daemon log says why.
- A launch that waited more than a second for that information logs how long.
- "Still loading" and "doesn't offer it" stay apart: when the catalogs are known and no account offers a model, the hold still says so.

### Known limitations

- `KNOWN-LIMITATION(profile-route-catalog-loading)`: when an account the profile could use is still loading at the deadline, the launch is not routed by the account order; it runs on the account the app named. To close: hold the launch in the app with a "still loading" state and route once the catalog is ready.

### Tests

- Session-level tests with a real Session: catalogs loading then ready (routed), catalogs that never load (not routed, after the deadline, with fake time), and an account the profile cannot use stuck loading (no wait). Launch tests for "ready without the model" against "still loading", and for an unnamed gateway still loading. Each failed first on the earlier code or with its rule disabled.

## Maintenance review

Launch path only: the daemon's profile route facts read the catalog with a bounded wait; the account-order mover still reads without waiting, and its snapshot test is byte-identical. The separate 3-second usage limit is replaced by the one 10-second deadline. Nothing new is stored in shared-settings state or the daemon config; no protocol change.

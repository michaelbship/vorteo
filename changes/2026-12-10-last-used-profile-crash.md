### Fixes

- The new-thread screen no longer fails to open after the last-used profile change: the stored profile is read with a finite cache lifetime, as the app's queries require.

### Test notes

- A new test renders the last-used profile hook in the app's unit setup, so a query option the app refuses at render fails a test. It fails on the earlier code with the same error and passes with this fix.

## Maintenance review

One option on one query; the stored value and its use are unchanged.

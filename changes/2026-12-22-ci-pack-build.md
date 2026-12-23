### Fixes

- The nightly CI build job packs its output again. It still listed a protocol folder that the build no longer creates, so the archive step failed.

## Maintenance review

Scope: the CI pack step and the check that rebuilds stale declarations, which skipped the same folder. The ignore rule stays, because checkouts built before the change still contain that folder. The app is unchanged and no inventory entry is affected.

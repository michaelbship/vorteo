### Fixes

- Host upgrades can finish while Dev is offline. Dev updates automatically when it reconnects and finishes current work.

## Maintenance review

The coordinator records deferred Dev upgrades, checks the installed target and takes a fresh snapshot before catch-up. Existing replacement and rollback checks still apply. The README overview and onboarding are unchanged.

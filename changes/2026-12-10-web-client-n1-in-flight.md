### Fixes

- A provider announcement for the catalog already shown is no longer skipped while a download of a different catalog is in flight, so a host that changes its catalog and changes it straight back cannot leave the superseded one on screen.

## Maintenance review

Client-only correction to the provider-snapshot push handler covered by an added step in `push-router.test.ts`; the feature inventory, README overview and onboarding are unchanged.

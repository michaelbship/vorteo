### Fixes

- Deferred Dev updates now survive a busy snapshot service and later rejected upgrade requests. Dev skips an outdated target if the Host moves on during catch-up.

## Maintenance review

Verified recovery across coordinator restarts, both Dev replacement paths and the existing journal limit. The README overview and onboarding are unchanged.

### Fixes

- Restore web interface updates for installations that already serve either version of the Vorteo PWA manifest. New exports use a URL based on the manifest's final bytes, and existing clients can still request the old URL.

## Maintenance review

Reviewed the PWA manifest and static publication behavior. The publisher keeps its collision checks, and regression tests cover both previously published manifests. The README overview and onboarding are unaffected.

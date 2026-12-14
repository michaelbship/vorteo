### Fixes

- Host source upgrades have separate deadlines for the build, candidate validation, daemon readiness and interface publication.
- Tracked Host upgrades can confirm a late activation from the running worker and installed release. Systems without native inspection report the outcome as unverified.

## Maintenance review

The restart queue retains the approved candidate across preparation, dispatch and recovery. The coordinator saves each phase deadline against the approved dispatch revision. An unresolved detached installer keeps new upgrades waiting after coordinator recovery, even if its parent upgrade has failed.

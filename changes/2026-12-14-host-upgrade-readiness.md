### Fixes

- Host source upgrades have separate deadlines for the build, candidate validation, daemon readiness and interface publication.
- Tracked Host upgrades can confirm a late activation from the running worker and installed release. Systems without native inspection report the outcome as unverified.

## Maintenance review

The restart queue retains the approved candidate across preparation, dispatch and recovery. The coordinator saves each phase deadline against the approved dispatch revision. When timing evidence is unavailable, the coordinator retains the dispatch, records any verified installed commit and bounds the matching hold separately. A detached Host installer with an unresolved outcome blocks snapshot restore in Installation controls and new Host upgrades from either Installation controls or the standalone installer.

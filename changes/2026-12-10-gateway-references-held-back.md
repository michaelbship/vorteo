### Fixes

- Rolling the coordinator back after a model gateway was saved no longer fails when a setting names the gateway: the primary connection, an environment's provider or metadata exclusions, a project's provider list, or metadata generation, for a live or a removed gateway. Those references wait beside the gateway definitions, out of the file an older coordinator reads, and come back after the update unless the older release changed that setting meanwhile.
- While a gateway is held back, the older release has no primary connection chosen, so its system threads run on Automatic.
- A save interrupted between the two settings files can no longer come back after a rollback: each gateway entry now records which shared-settings file it belongs to and whether that file was written.

### Known limitations

- `gateway-definitions-revision-match` (the gateway list restore change note gives the full description): when an older coordinator wrote the shared settings, the last committed gateway entry is matched by settings revision only. After a re-enrollment on the older release that then saved past that revision, the stored gateways and references come back into the new catalog. A save committed in the instant before a crash, followed by a rollback before the new coordinator starts again, is not put back.

### Test notes

- `settings/runtime.test.ts` checks the shared-settings file against the rules the live/main coordinator (c77182376) applies at start: no gateway account setup, every provider reference in the provider list, every metadata exclusion a listed metadata provider, and no gateway id anywhere. It also covers an older release's edit winning, and both crash orders.
- The cross-version runs used live/main's own code from a checkout of that commit. They ran outside the repository and are described in the gateway-rapid progress notes. In 63 generated cases, every subset of the five reference places, for a live and a removed gateway plus a conflicted state, the old settings service started and saved, and the new one read everything back. One start of live/main's real coordinator process ran on a copy of the new state, and after it the new coordinator kept the delivered gateway key.

## Maintenance review

Completes the rollback safety of model gateway accounts. The settings journal holds back every reference to a gateway, not only its definition, and records per entry the checksum of the matching `state.json` and a commit mark. `docs/providers.md` now says correctly that the newer daemon restores the gateway mark after a daemon rollback. README overview and onboarding are unchanged.

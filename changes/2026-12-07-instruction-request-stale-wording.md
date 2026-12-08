### Fixes

- An agent instruction change that can no longer be applied now says Vorteo's settings changed after it was written, instead of saying the instructions changed. The coordinator treats a request as out of date when any shared setting changes, so the old wording could be untrue.

## Maintenance review

Interface copy only, in the instruction request review. The coordinator compares the whole settings revision, which any shared-settings change raises, so "Instructions changed after this request" was untrue when another setting changed. Found by an isolated end-to-end check in which a startup settings step made two fresh requests stale. A separate coordinator change proposes judging staleness by the instructions text; this wording stays accurate either way. Inventory unchanged: it already says such a request is marked Stale and offers only Reject. No tests change, since none assert copy. README overview and onboarding are unchanged. Not installed.

### Fixes

- Report signed-out accounts and their usage pools as unavailable for placement even when a cached reading shows remaining quota.

## Maintenance review

The read-only quota reporting inventory and agent presets guide describe the signed-out result. The existing usage aggregation test covers a signed-out account whose cached reading still shows room. The tool still reads the existing usage snapshot and sign-in marks, with no new requests or wire fields.

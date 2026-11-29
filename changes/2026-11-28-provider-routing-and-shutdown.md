### Fixes

- Revoke Hub execution authority before awaiting Factory shutdown so a pending create cannot register an owned agent after shutdown begins.
- Configure managed account resolution inside the provider runtime, keeping generic daemon startup independent of individual providers.

## Maintenance review

The existing terminal-hook bootstrap rule and Hub shutdown recovery assertion remain intact.

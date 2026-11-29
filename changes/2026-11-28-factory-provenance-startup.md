### Fixes

- Keep the daemon and ordinary agents available when Lean Factory cannot recover its runner identities. Log the failure and disable Lean for that daemon process.

## Maintenance review

The bootstrap regression covers a failed provenance initializer, ordinary agent creation and refusal of an unverified Factory Reviewer.

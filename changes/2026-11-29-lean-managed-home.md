### Fixes

- Managed Dev refuses Lean Factory activation before saving a repository claim that would block the Host.

## Maintenance review

The two-daemon test verifies that a refused Dev activation leaves no saved project and that the Host can then claim the repository.

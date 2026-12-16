### Fixes

- Upgrades can now reconnect release histories that the installer downloaded separately. This prevents a false warning that the next version would lose installed changes.

## Maintenance review

The coordinator fetches up to 128 more generations when a shallow checkout cannot find a common ancestor. It verifies the original candidate and checks for lost changes before taking a snapshot.

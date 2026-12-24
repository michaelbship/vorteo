### Fixes

- Linux Nodes report an unknown power source when supply readings are missing or inconclusive. Agents see AC power only when a mains supply confirms it.

## Maintenance review

The new reading affects remote status only. The scheduler still uses the first battery’s discharge state. Focused checks cover unavailable supply data, charge limits and battery holds.

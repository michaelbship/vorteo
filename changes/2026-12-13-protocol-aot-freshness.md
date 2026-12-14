### Fixes

- Refresh missing or stale protocol validators before the live development interface starts.
- Match generated validator metadata by message tag so reordering schemas preserves the matching entry.

## Maintenance review

The generation path checks for missing tags and stale output files before launch. The change affects local development tooling and preserves the wire format and README onboarding.

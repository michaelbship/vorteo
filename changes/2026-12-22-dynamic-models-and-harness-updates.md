### Features

- Retire the static curated Claude model manifest so all Claude models and capabilities (fast mode, thinking options, defaults) are discovered directly from the live Claude Code harness and persisted on disk across restarts and offline periods.
- Add automatic Host-side provider harness version checks across built-in and plugin providers with install-method-aware upgrade instructions and calm, dismissible sidebar and Settings prompts when a harness falls behind.

### Fixes

- Replace manifest-membership checks with structural Claude model ID parsing so newly discovered releases automatically work for cross-account failover and per-family quota scoping.
- Fix model upgrade matching for hyphenated Claude model versions and 1M variants so Review model upgrades recognizes same-family Claude profiles and workspace threads.

## Maintenance review

Updated `docs/protocol-compatibility.md` with `COMPAT(providerHarnessUpdates)` for the optional `latestVersion` and `checkedAt` fields on `ProviderCliUpdateSchema`. README overview and onboarding are unchanged.

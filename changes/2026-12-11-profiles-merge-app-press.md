### Fixes

- Brings in the app follow-up's second commit: pressing a gateway account in the new-thread Account step now keeps that account as the owner's pick. The automatic start step no longer replaces it with the provider's default profile.

### Known limitations

- None new.

### Tests

- The app's real-door test for the gateway press (failed first on the previous app commit). The full combined check runs on the head that follows.

## Maintenance review

Merge of app-only changes. Nothing new is stored in shared-settings state or the daemon config.

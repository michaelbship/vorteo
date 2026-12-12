### Features

- A new thread starts on the profile used for the most recent thread, on any account. A thread launched on an account's own defaults clears it, so the next thread follows the provider used last. After an update, before any profile is remembered, and when the remembered profile has been removed, the provider used last decides as before; a brand-new install starts on the first account in the order.
- In the new-thread account picker, an account without saved profiles reads "Account defaults" instead of "No available profiles", since Send uses that account's defaults.

### Known limitations

- last-used-subscription-half: only "last used overall" is remembered. The "Last used subscription" half, where gateway threads don't count, waits for the "New threads open on" setting to reach this branch. To close: record the subscription half and let the setting pick at read time.

### Test notes

- Unit tests cover the stored value: empty after an update, the most recent profile, cleared by a launch on account defaults, fields from a newer app kept, and an unreadable value read as nothing remembered.

## Maintenance review

The remembered profile lives under its own storage key, so apps that predate it keep their create-agent preferences unchanged and ignore it, and a rollback loses nothing. Both new-thread launch paths record it after a successful create. The composer tries it before the provider's default profile and before the first account.

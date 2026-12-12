### Fixes

- The Quotas card and quota admission no longer show a provider switched off while its usage reading was finishing, and switching a provider off and on again during a reading no longer makes the reading fail.

## Maintenance review

Follow-up to the "never read usage for a provider switched off" change; the usage entry in the inventory already describes the behaviour. The built-in usage service now waits for usage history to load before its one switch check, and nothing is awaited between that check and the response, the history record or the list cache (`ProviderUsageHistory.recordLoaded`). Per-provider switch epochs keep a reading started before a switch change from being returned or kept. An explicit reuse result replaces the null marker for a skipped reader, and a reused reading that is gone is skipped. Every read, peek and completion check goes through the one function that records switch changes, advances the epochs and clears the list cache, and a list is cached only under the generation its read started with, so a provider switched off during a read and back on before the next one is read afresh. Three usage service cases fail on the previous commit or round: a switch while history loads, an off-and-on during an overlapping read, and a read that finishes while off followed by a switch back on. README unchanged. Not installed.

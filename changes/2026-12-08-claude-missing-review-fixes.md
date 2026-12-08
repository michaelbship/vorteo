### Fixes

- **Start a new Claude session here** now does nothing on a second press or from another device instead of showing an error, and it is refused while Claude still has the conversation. Sends are no longer refused for a Claude account whose projects folder cannot be found, and a queued message refused because the conversation is gone is marked as not sent instead of "may have reached the agent".

## Maintenance review

Updates "A Claude thread whose saved conversation is gone" after independent review. A missing projects folder counts as "cannot tell", and ids that are not UUIDs are not looked up. Starting fresh checks a loaded thread again and ignores a request for a session the thread has already left. A queued delivery refused this way settles as failed. A refused send still records owner evidence, as a held Codex thread's does; that is left for one change covering both.

### Fixes

- Let a command error match its own live row during catch-up, while carrying reported reply models into fetched history

## Maintenance review

Restored the existing catch-up matching rules and kept the reply metadata needed by the footer. The reducer tests cover a live command error, a model that arrives with history, and two distinct replies that share a prefix. A prefix match alone never carries a model into the second reply. Updated the message timing and reply model inventory and the cache compatibility note. The README overview still applies.

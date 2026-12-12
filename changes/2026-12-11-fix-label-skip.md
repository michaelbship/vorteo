### Fixes

- After a label save failed, a later save that did not broadcast the agent could make the client's retry look like a write that changed nothing, so it was skipped and other windows never showed the label; a resend arriving while an older whole-record save of the agent was still queued could also be skipped and leave the old labels stored. A label write is now skipped only after queued saves have landed, and never while labels from a failed save have not yet been broadcast.

## Maintenance review

Daemon label write path only, with no wire or settings change; the feature inventory, README overview and onboarding are unchanged.

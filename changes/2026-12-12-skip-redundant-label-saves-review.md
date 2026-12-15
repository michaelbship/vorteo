### Fixes

- When a label write changed nothing, the thread sent back to the sender also reached the sender's other tabs and the workspace list. Only the agent subscriptions of the connection that sent the write now get it, and only when the daemon actually skipped the save. That copy carries no agent directory sequence number, so another tab's sync cannot skip over a number only the sender saw.
- A label resend no longer skips the save that repairs a journal entry whose save failed partway, so that entry cannot reappear after a restart.
- The skip now compares the record a save would write with a digest of the record last written, not with the record kept in memory, which shares parts with the live thread. A change made in place on one of those parts is therefore still saved by a resend.

## Maintenance review

Review follow-up to the label skip, daemon only. The agent manager reports whether a label write was skipped; the session refreshes only the requesting connection's agent subscriptions, without workspace updates and without advancing the shared agent directory sequence. The Factory adapter discards the new result to keep its `Promise<void>` port. The skip also requires that a save would not rewrite the journal sidecar, using the same condition as the record write, and compares a SHA-256 digest of the record each write stores (without the journal and the two activity times), taken in the same step that serializes the main file; records loaded at startup have no digest, so their first resend saves once. No wire, schema or settings change. The feature inventory, README overview and onboarding are unchanged.

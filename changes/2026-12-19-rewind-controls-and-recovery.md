### Features

- Rewind closes its menu at once and asks before restoring files or removing later messages. Rewinding only the conversation at the latest prompt skips the question, even after a reply. Stop stays available while you type.
- Rewind progress shows on every connected device, also when a thread is opened from its details.

### Fixes

- Stop asks the provider to interrupt a running Rewind. After two seconds it closes the session and reloads the same thread without archiving it, and a slow close can be retried. A stopped file rewind leaves a warning until you dismiss it.
- A busy thread refuses Rewind without pausing its queue, a Rewind stopped before it starts leaves the queue as it was, and a closed or archived thread stays closed when an old Rewind returns.
- On a phone, focus starts on Cancel in the Rewind confirmation, stays inside it, and returns to the Rewind button when it closes.

## Maintenance review

The snapshot gains optional `rewind` and `rewindNotice` fields behind the `rewindProgress` capability, dated the day this lands; older clients keep the original cancellation path. The run tracker reserves the session for a Rewind. The run-bound replacement hold that keeps messages, Stop and Rewind from leaving a thread stuck when they overlap is a later step of this pull request, after the accounts work. The inventory gains the Rewind controls and recovery entries; all nine translations were updated. README overview and onboarding are unchanged.

### Fixes

- Setting a label a running thread already has no longer saves the thread and sends it to every connected window. Older clients resend open-tab labels, and each broadcast made every old window resend again, which kept the daemon busy. Only the client that sent the label gets the thread back.
- A label resend is still saved and broadcast when the stored thread differs from what a save would write: after a failed save (of labels, an attention change or anything else), after a stale write put an older record back, or while that thread's earlier save is still queued. A slow save of one thread no longer delays label writes on another.
- When a worker team paused at a usage limit, the "Team paused" message was saved from copies of its threads, so the next save of a thread (a label resend, for example) erased it from storage and every window. The pause now applies to the threads themselves.

## Maintenance review

Daemon only: the live-thread label write, a storage check that builds the record a save would write inside that thread's write queue and compares it with the stored one (ignoring the two activity times streaming advances without a save), tracking of failed saves until the next broadcast, the session's reply to the sender, and the team pause on a usage limit. No wire, schema or settings change. Builds on the copied native session safeguard from the Codex thread recovery change, which the comparison reuses. Updated the "Quota stops and schedule admission" inventory entry for the pause message; the label skip changes no listed feature. README overview and onboarding are unchanged.

### Fixes

- Stop turn and switch holds queued messages until the new profile is ready. If switching fails, pending messages stay paused for review.
- Restore accepted prompts and their attachments when a provider replays only undated replies after a restart.
- Live previews groups distinct links under their service and removes duplicate destinations from the list. Saved links no longer claim a verified running status.

## Maintenance review

Reviewed profile switching, queue admission and preview identity. The app requires Host support before combining a stop and switch. Existing pauses and artifact history are preserved.

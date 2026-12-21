### Fixed

- When a message replaces a running turn, its sender receives the result of that attempt. Stop frees a pending replacement so queued messages can continue. Rewind leaves files and the queue alone if another message has reserved the thread.

## Maintenance review

- A replacement reserves its own run across cancellation and startup. Cleanup only releases the matching reservation, and late failures can reach history without changing a newer turn.
- Restored regression coverage for overlapping starts, Stop, Rewind, runtime cleanup and closure. Updated the owner-message entry in the customizations inventory. Wire and storage formats are unchanged.

A held thread uses the owner's one-turn permit when Stop cancels the start before dispatch. A continuation from that request is refused.

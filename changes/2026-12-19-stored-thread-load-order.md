### Fixes

- Reopening or resuming a stored thread waits for its earlier queued updates, so the runtime starts from the current record.

## Maintenance review

- The loader, manager restore check and direct resume read a snapshot through the same per-thread storage queue as writes. A failure is reported to the operation that encountered it, and the queue remains available for later reads or writes.
- The loader tests pause a real storage write through an injected writer. They verify that a cold load uses the written mode and a direct resume uses the written launch settings.

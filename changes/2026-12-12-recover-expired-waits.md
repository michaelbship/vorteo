### Fixes

- Keep Retry available after installation history fills up. Hide it after a newer Host installation, even if a rollback restores the original version.
- Check the saved wait limit before resuming a paused installation after a restart.

## Maintenance review

Verified that a deferred Dev update can expire, survive history pruning and retry once. Covered delayed policy loading and a Host rollback after an expired request.

### Features

- Schedule a profile switch after the current turn and cancel it from the queue before it starts.

### Fixes

- Keep an unsaved conversation usable when browser access changes before its first message.
- Restore eligible goals paused on compatible accounts and report when a goal needs attention.

## Maintenance review

Reviewed first-turn persistence, goal budget limits, protected session history, queue order, cancellation and recovery after an interrupted switch. The Host advertises scheduling support separately so old Hosts cannot mistake a schedule for an immediate switch.

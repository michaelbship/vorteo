### Fixes

- A late answer to the "Ask me" question moves only threads that are still held: their own account is still out, nothing in the order has room, and the chosen account is still one they may take. Threads that continued after a reset stay where they are.
- The "Ask me" question closes, and is withdrawn, when the earliest reset passes, when "Move threads in this order" is turned off or the end-of-order choice changes, or when no thread is held any more. A later episode gets a new question with its own reset time and choices. An answer to a closed question moves nothing and the thread says so.
- "Wait" with no reset time reported no longer asks again a minute later. It holds until those threads are free again, which means some account in the order had room.
- An answer that arrives after moves were turned off, or after the end-of-order choice changed to "Wait for a reset", moves nothing and says so.
- Each "Use" choice now says why it is only a manual choice: billed per use, a gateway, or no usage meter.
- The Quotas account order card shows where the daemon counts threads now ("Threads on"), relabels the old Now and Next as "First with room" and "Next with room", and says in one line that threads stay on their account until it runs low and never move back up the order.

### Known limitations

- Threads never move back up the order after an earlier account recovers. (`account-order-no-move-back`)
- After a rollback to a release without this decision, an answer to an open shared question reaches its anchor thread as an ordinary answer; nothing moves. Withdraw open account-order questions before a rollback. (`account-order-answer-after-rollback`)

### Test notes

- The rollback checks now run in the suite. They load the daemon's config.json with the strict persisted schema, which has no `accountOrderMoves` key, and the coordinator's state.json and backups with the settings schema without that key. Both also check that the key written inline is refused.

## Maintenance review

The changes follow the independent review of 2dd316b93 (blocker B1, should-fix S1 to S3, minor M1 to M3). The move rule's judgement is now one function, `judgeEndOfOrder`, shared by the question's lifecycle and by the owner's chosen move; the chosen move re-judges each thread before moving it, so a stale answer cannot move a thread whose account came back or reach a paid route the owner did not mean. The decision file gained `waitingFor` and `closed`, both with defaults, so a file from the earlier slice still reads. The retired per-daemon order (store, get and set requests, the `accountOrder` feature, client methods and permissions) is removed; it never shipped. For S3, the card was relabelled rather than computing a guess: "Threads on" uses the daemon's own per-account thread counts, and "First with room" is what the old "Now" always meant. Each fix has a test that fails without it, including a Host demo through the real wiring: after Home recovers, a late "Use Spare" answer moves nothing, and the next episode gets a new question.

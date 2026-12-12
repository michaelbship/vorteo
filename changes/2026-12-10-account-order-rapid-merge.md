### Maintenance

- Brought the account-order move rule onto Rapid's live code: queued, scheduled, limit-stopped, closed-thread and new-thread moves now build on the current account switch.

### Test notes

- `message-queue/delivery.test.ts` has an existing intermittent edit-hold failure ("The delivery attempt is no longer current"), seen on the Mac base before any account-order change. It passed in this run.

## Maintenance review

Merge of the Mac `feat/account-order` work (2ba9a1863) into Rapid's `live/main` (c77182376). The protocol compatibility page keeps both new sections. The account switch keeps Rapid's planned-switch structure and records the account-order cooldown on each planned switch. The owner-send switch test's stand-in snapshot gained the `listModels` call that Rapid's switch now makes; the daemon already passes the real snapshot manager. The switch command's record checks and reason moved into two small helpers to stay within the complexity limit; behaviour is unchanged. Focused account-order, usage-limit, schedule, queue, switch and usage suites with both Host demos: 342 of 342.

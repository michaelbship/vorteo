### Fixes

- Keep an interrupt sent to a thread on a signed-out account waiting for the sign-in instead of losing it and leaving its sender without an answer.
- Stop the daemon from retrying a held message without end while it shuts down; the sender is told the message was not delivered.

## Maintenance review

Builds reproduced both faults on the signed-out account hold before its first delivery, so neither reached an installation.

Lost interrupt. The hold made the message dispatcher answer "deferred" for a recipient on a signed-out account. Delivery put a deferred batch back in its lane and then let waiting interrupts overtake it, assuming an interrupt always goes through. A held interrupt was taken out of the lane a second time, turned away again and dropped: nothing pending, its receipt never settled, nothing delivered after reconnecting. An interrupt that is turned away now returns to its lane and waits with everything behind it. The overtaking pass runs only when the batch that deferred was a steer, so a deferred interrupt is not dispatched twice in one pass.

Shutdown. `close()` flushes every lane until none has work, on the rule that nothing defers once delivery is closed. The hold broke that rule, so a held message was put back and flushed again in a tight loop. `DispatchRequest` gained `lastAttempt`, true once delivery is closing. On a last attempt the dispatcher throws the signed-out refusal instead of deferring, and delivery itself refuses any batch that still comes back as waiting, so the loop ends whatever a dispatcher does. The sender's receipt is rejected with the reason.

Decision. A held message is refused at shutdown, not saved. Saving it would need a store for agent messages that survives a restart, which is a separate change. Messages logged for replay were already refused at shutdown, so this matches existing behaviour.

Unchanged: owner sends, queue order, interrupts overtaking steers for a recipient that is merely busy, and the 30 second retry.

Checked with the delivery suite, 20 cases including two new ones bounded at 8–10 dispatch attempts (covering both a standalone held interrupt, an interrupt overtaking a waiting steer, and held shutdown with `lastAttempt`), and the signed-out registry suite. Both new cases fail on the previous code: one never settles its receipt and the other exceeds its attempt bound. No real provider, prompt or live queue was used.

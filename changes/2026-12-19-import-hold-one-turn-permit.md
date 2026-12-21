### Fixes

- A held thread's owner-started turn no longer lends the owner's permission to work it spawns: a goal continuation, a usage-limit resume or a queued delivery that runs afterwards is refused, as for any other origin. Only a message the owner's app successfully queues, edits, sends now or retries can carry a queued permit. Opening an item or discarding a failed delivery does not authorize it. A marked message is delivered once, and after a daemon restart it is refused with a reason to send it again.

## Maintenance review

The owner context is now a permit for one held turn, used up at the hand-off, and account moves inside the same context are refused once it is used. A manager test runs a goal continuation and a timer-started resume inside the owner's request and checks that only the owner's own turn starts; it failed with three turns before the change. A question reply gets its mark only once the reply is queued. The owner's own Send now and Retry take a fresh mark, so a held thread does not refuse them; a session test sends a queued message now and failed before that change. A queued mark is removed when its message is deleted, the thread is archived or the hold is lifted. The mark is kept in memory only, so a restart drops it and the message is refused rather than delivered. No wire or storage changes. README overview and onboarding are unchanged.

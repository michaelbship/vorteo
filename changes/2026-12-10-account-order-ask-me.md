### Features

- When every account in the owner's order is out and the end-of-order choice is "Ask me", Vorteo asks once in Open questions for all held threads. The owner can wait for the earliest reset, or choose a paid or gateway account from the order; every held thread then moves there once, with the reason in its journal. With "Wait for a reset", nothing is asked and each held thread says why it waits.

### Known limitations

- The shared question sits on the first held thread. If that thread is archived before the answer, the decision stays open. (`account-order-ask-anchor`)
- "Use" offers at most five accounts. (`account-order-ask-choice-cap`)
- After a daemon restart, a held thread may record its wait reason once more. (`account-order-wait-note-memory`)
- A limit-stopped thread moves on the next once-a-minute resume pass, not right after its stop settles. (`account-order-move-delay`)
- Governed (managed team) schedules never follow the account order; they keep their own recovery policy. (`account-order-governed-schedules`)
- Only Claude accounts are judged, and only direct full sign-ins move automatically; Codex and other families stay where they are. (`account-order-claude-only`)

### Test notes

- `message-queue/delivery.test.ts` has an existing intermittent edit-hold failure ("The delivery attempt is no longer current"), seen on the Mac base before any account-order change.
- The account-order Host fixture now removes its folder with retries, because the daemon can still be writing there when a demo closes.

## Maintenance review

Recovered the Mac's uncommitted "Ask me" slice: the decision module, the owner-send listener, the Host fixture and the demo survived. The lost manager and startup wiring was redone: a daemon-owned question and journal line on a thread whether or not it is loaded, and an answer interceptor that marks the answer delivered so it never reaches the thread as text. After the owner's choice, each moved thread's queue is woken, and held schedules recheck once. When the end-of-order choice is "Ask me", gateway, paid and setup-token accounts in the order that are not removed or disabled are judged as manual routes, so the question can offer them; automatic moves never use them, and the Quotas status read still shows them as unable to move. Two accounts with no account ID or config folder are no longer treated as one sign-in. The Host demo passes: one question for three held threads, one answer, three moves and exactly three turns on Spare. With the startup wiring set aside it fails, because no question is raised. Six focused unit tests cover the wait answer, "Wait for a reset", an invalid answer, a restart and a thread that moved before its verdict.

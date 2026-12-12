### Fixes

- Only the owner's own tap in his app counts as his pick of an account. Before, any client that sent `accountChosenByOwner: true` with a new thread (a command-line client, an agent creating a worker, a schedule) made that thread count as owner-picked, so its later turns could go past the plan on Claude extra usage the owner never chose. Now only the owner app's own new thread (the routing opt-in `session.ts` sets) is marked.
- A "When a plan runs out" file that cannot be read now means Wait, never the default.
  - Coordinator: a damaged or later-version `shared-settings/paid-usage.json` makes that coordinator hold Wait and log it once. The file is left byte-for-byte as it is through every other settings save. When the owner saves a new choice, the damaged file is first moved aside (`paid-usage.json.unreadable-<time>`) and kept.
  - Daemon: its own damaged or later-version `paid-usage.json` reads as Wait, with a warning, until the coordinator sends the owner's choice again.
  - Before, both fell back to the default (Per account, OpenAI on "Use credits"), and the coordinator's next save overwrote the file. So an owner who had chosen Wait could start spending credits without a word.

### Notes

- One tap at launch covers the whole thread. When the owner picks the account himself for a new thread, that thread's later automatic turns (queued messages, wakes, reviews) may go past the plan on readable paid usage under every setting, for as long as the daemon runs and the thread stays on that account. After a daemon restart they follow the setting like any other thread (paid-usage-owner-pick-in-memory).
- Schedules and other automatic launches without the owner's pick follow "When a plan runs out" alone. Under the default (Per account), an OpenAI schedule keeps going on its credits once its plan is used up, and a Claude schedule waits.

### Known limitations

- paid-usage-unreadable-latch: while the coordinator's file is unreadable, the app shows Wait rather than the lost choice. An owner who saves Wait itself leaves the damaged file in place; it still reads as Wait after a restart.

### Test notes

- Red first against 3dda51f9f: the command-line and callerAgentId requests claiming the owner's pick, under Wait and under Claude on "Only if I pick" (session.profile-route.test.ts), the create command without the opt-in (owner-pick-paid-usage.test.ts), and the truncated and later-version files for both copies (paid-usage-file.test.ts, both).
- The rollback gate also runs the release Rapid runs now (lab-20261212T024238Z-2e26fccb, 88a27ffe6) as an older coordinator and daemon, beside 70bd2c48e and 10da53b2d.

## Maintenance review

Server only. One condition in the create command; the coordinator's settings journal gains an in-memory latch for one sidecar file; the daemon's sidecar reader tells a missing file from an unreadable one and takes an optional warning sink, wired to the daemon logger in bootstrap. No stored shape changes.

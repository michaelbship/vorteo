### Features

- Settings › Accounts has a new block above the list, "When a plan runs out", with three choices. It decides whether an account may go on past its plan, on money beyond the plan, when Vorteo picks that account by itself.
  - Keep going: every account whose paid usage Vorteo can read may go on (OpenAI credits above 0, Claude extra usage on). One line says: "Includes Claude extra usage, which is billed."
  - Wait: no account goes past its plan by itself (the rule before this change).
  - Per account: each account whose paid usage is readable now shows its own choice, "Use credits" or "Use extra usage" against "Only if I pick". Google, Copilot, accounts with no balance and model gateways show nothing.
- Default, on upgrade and for a new install: Per account, OpenAI accounts on "Use credits", Claude accounts on "Only if I pick". An account added later follows its kind until the owner sets it.
- An account the owner picks himself for a new thread may go past its plan under every choice, Wait included, while its paid usage is readable. Its later queued turns and wakes count the same pick.
- Where it applies:
  - Profile launches: an account allowed past its plan is used only when no account in the order can run any of the profile's models on its plan (a nearly-out plan, which cannot cost money, still goes first). A Codex account skipped only because the owner did not allow it says so in the hold: "... is out of its plan and would use credits. Pick OpenAI 1 yourself to use its credits."
  - The launch quota gate for queued turns, schedules, wakes and reviews: a used-up plan window no longer blocks an account that may go past its plan. A provider's own refusal (a live stop or a held thread) still blocks.
- Model gateways never take part; they run only when the owner picks them.
- Vorteo only reads balances and the extra-usage state. It never turns paid usage on, buys credits or tops them up.

### Known limitations

- paid-usage-default-per-account: the default is Per account with OpenAI on "Use credits" and Claude on "Only if I pick", chosen by the owner on 11 December ("use the credits"); an install that never opens the setting therefore lets OpenAI accounts spend credits above 0 by themselves. Marked in protocol installation-settings.ts.
- paid-usage-mover-plan-only: automatic moves of running threads judge plan windows only and ignore the setting. Marked in owner-send.ts with what it would take to include it.
- paid-usage-owner-pick-in-memory: the owner's own pick of a thread's account is kept in daemon memory; after a daemon restart the thread's later turns follow the setting like Vorteo's own pick. Marked in agent-manager.ts.
- paid-usage-backups: settings backups never hold the setting, as for "Move in order", so restoring a backup keeps the current choice. Marked in settings/runtime.ts.
- paid-usage-codex-cli-unverified: whether the Codex CLI itself keeps running on credits after its plan is out is not verified on a real account; if it stops anyway, letting the launch through only moves the failure into the turn. The check needs the owner's approval because it may spend credits.
- paid-usage-free-room-first: under Keep going a profile launch still prefers any account with plan room anywhere in the order over one that would spend; the quota gate, which judges one thread's own account, has no such order.

### Test notes

- Red first: the verdict table, the gate cases and the owner's pick were run against the base code with only the new helpers in place (19 failures), then pass with the change.
- profile-route.paid-usage.test.ts: a row per setting by account kind (OpenAI with and without credits, Claude with extra usage on and off, a gateway), for Vorteo's own pick and the owner's; the order of last resorts; the hold wording.
- account-quota-gate.paid-usage.test.ts: credits above 0 with a used-up plan, at 0, Wait, Only if I pick, Claude extra usage, a gateway, the owner's pick, live stops and holds still blocking, a waiting owner-picked thread waking.
- owner-pick-paid-usage.test.ts: a real create command and agent manager: an owner-picked Codex thread's queued turn runs under Wait while credits are above 0.
- Sidecars: both files, an older coordinator's and daemon's strict parsers, rollback with an older coordinator's own edit and re-upgrade, unreadable files.
- server.e2e.test.ts and service.test.ts: the header and query filters, and the projection keyed by each daemon's local account id.
- paid-usage-settings.browser.test.tsx: the real Accounts page at phone width with a fake coordinator and synthetic readings; pictures in paid-usage-captures.

## Maintenance review

Protocol: one optional settings field behind a header and an admission query, and one optional daemon config field, both kept in sidecar files; no new key in state.json, config.json or the account definitions. One shared pure function (paidModeReadable) moved into the protocol package for the daemon and the app. Daemon: the profile verdict gains a last-resort kind and two skip reasons; the quota gate gains one optional callback and one check option; the agent manager keeps an in-memory map of owner-picked threads. App: one settings block on the Accounts page.

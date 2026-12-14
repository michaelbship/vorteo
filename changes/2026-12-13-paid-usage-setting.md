### Features

- Settings › Accounts has a new block above the list, "When a plan runs out", with three choices. It decides whether an account may go on past its plan, on money beyond the plan, when Vorteo picks that account by itself.
  - Keep going: every account whose paid usage Vorteo can read may go on (OpenAI credits above 0, Claude extra usage on). One line says: "Includes Claude extra usage, which is billed."
  - Wait: no account goes past its plan by itself (the rule before this change).
  - Per account: each account whose paid usage is readable now shows its own choice, "Use credits" or "Use extra usage" against "Only if I pick". Google, Copilot, accounts with no balance and model gateways show nothing.
- Default, on upgrade and for a new install: Per account, OpenAI accounts on "Use credits", Claude accounts on "Only if I pick". An account added later follows its kind until the owner sets it.
- Only the owner's own tap in the app (with the owner-routing opt-in) counts as the owner's pick of an account. An account the owner picks for a new thread may go past its plan under every choice, Wait included, while its paid usage is readable; its later queued turns and wakes count the same pick while the daemon runs and the thread stays on that account.
- An unreadable or later-version `paid-usage.json` sidecar fails closed to Wait (never the default) and logs a warning:
  - Coordinator: latches Wait for the coordinator's lifetime, leaves the damaged file byte-identical through unrelated saves, and moves it aside (`paid-usage.json.unreadable-<time>`) when the owner saves a new choice.
  - Daemon: reads a damaged or later-version sidecar as Wait with a warning until the coordinator projects the owner's choice again.
- Where it applies:
  - Profile launches: an account allowed past its plan is used only when no account in the order can run any of the profile's models on its plan (a nearly-out plan, which cannot cost money, still goes first).
  - The launch quota gate for queued turns, schedules, wakes and reviews: a used-up plan window no longer blocks an account that may go past its plan. A provider's own refusal (a live stop or a held thread) still blocks.
- Model gateways never take part; they run only when the owner picks them.
- Vorteo only reads balances and the extra-usage state. It never turns paid usage on, buys credits or tops them up.

### Known limitations

- `paid-usage-default-per-account`: the default is Per account with OpenAI on "Use credits" and Claude on "Only if I pick"; an install that never opens the setting lets OpenAI accounts spend credits above 0 by themselves.
- `paid-usage-mover-plan-only`: automatic moves of running threads judge plan windows only and ignore the setting.
- `paid-usage-owner-pick-in-memory`: the owner's own pick of a thread's account is kept in daemon memory; after a daemon restart the thread's later turns follow the setting like Vorteo's own pick.
- `paid-usage-backups`: settings backups never hold the setting, as for "Move in order", so restoring a backup keeps the current choice.
- `paid-usage-unreadable-latch`: while the coordinator's sidecar is unreadable, the app shows Wait rather than the lost choice, and saving Wait itself leaves the damaged file in place.
- `paid-usage-codex-cli-unverified`: whether the Codex CLI itself keeps running on credits after its plan is out is not verified on a real account.
- `paid-usage-free-room-first`: under Keep going a profile launch still prefers any account with plan room anywhere in the order over one that would spend.

## Maintenance review

Protocol: one optional settings field behind a header and an admission query, and one optional daemon config field, both kept in sidecar files; no new key in `state.json`, `config.json`, or account definitions. One shared pure function (`paidModeReadable`) lives in `@getpaseo/protocol/paid-usage` for both daemon and app. Server: profile routing adds a last-resort verdict and two skip reasons; `AccountQuotaGate` adds an optional `mayGoPastPlan` callback and `ownerPicked` option; `AgentManager` tracks owner-picked accounts in memory; coordinator and daemon sidecar readers fail closed to Wait on unreadable or later-version files. App: one settings block on Settings › Accounts.

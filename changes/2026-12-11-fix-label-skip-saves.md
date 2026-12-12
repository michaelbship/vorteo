### Fixes

- After a thread's save failed (for example a move to another workspace), any later broadcast, even one that saved nothing, let a resend of the same labels be skipped, so storage could keep the old workspace. A thread whose save failed is now marked until a later save of it succeeds, and a label resend saves it until then.

## Maintenance review

Scope: the daemon's skip of unchanged label writes and its tracking of failed thread saves; wire formats are unchanged. The feature inventory, README overview and onboarding are unchanged.

### Fixes

- A resend of labels a thread already had was skipped when no save had failed, even if another write had since put an older record back (for example a stale usage-hold write undoing a move), so storage kept the old workspace. A resend is now skipped only when saving the thread would store exactly the record already stored, checked in the thread's write queue; storms of unchanged label writes still save and broadcast nothing.

## Maintenance review

Scope: the daemon's skip of unchanged label writes and a storage check that builds the record a save would write; wire formats are unchanged. The feature inventory, README overview and onboarding are unchanged.

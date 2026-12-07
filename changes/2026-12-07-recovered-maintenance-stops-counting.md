### Fixes

- A native helper failure verified as recovered no longer asks for attention on System Health.
- A failed session host install or removal stops asking for attention once the coordinator observes the session host installed and answering, or removed, after the failure. A failed restart still counts.

## Maintenance review

Updated the System status and restart controls entry for helper failures verified as recovered and session host failures the live status shows resolved. Interface only; no protocol change. README overview and onboarding are unchanged.

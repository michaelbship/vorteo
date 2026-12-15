### Fixes

- Schedules, blocked-work review and automatic resume read a connected Claude account's thread with its actual model, so one model family's limit no longer holds that thread's work on another family.
- A setup-token Claude account keeps a model family's limit after a shorter limit on the whole account ends, instead of showing that family as free until its real reset.

## Maintenance review

Group fix for two cache review findings in 96-core. The three callers of the thread quota model now pass the resolved provider type, as the agent manager already did; the schedule service reads it optionally from its agent manager. The last-limit store keeps one stop per model family plus one for the whole account, each until its own reset; a family's stop ends an earlier stop of the whole account, and the setup-token reading shows one window per stop in force, with family windows given their own ids. Bounded by families per account. Covered by one resume case and one store case. README overview and onboarding are unchanged.

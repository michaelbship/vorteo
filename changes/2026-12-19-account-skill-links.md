### Features

- Claude threads on an account or model gateway see the user's personal skills, linked into the account's own Claude folder before they start. Running Claude and Codex threads take up changed built-in Vorteo skills at their next turn.

## Maintenance review

- Session host: the `refreshSkills` call is gated on `COMPAT(hostedSkillRefresh)`, documented under protocol compatibility with its removal date. Known limit: the skill release counter can rise when nothing changed.
- Inventory entry added. README overview and onboarding are unchanged.

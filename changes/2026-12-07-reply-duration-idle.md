### Fixes

- A reply's "Worked for" time no longer counts hours a thread sat idle: an account or model switch, an owner command or a plugin row added later no longer stretches the stopped turn to its own time.

## Maintenance review

Revises "Message times and reply models" in the interface inventory: turn timing counts only the turn's own working rows, keeps the layout's turn boundaries, splits where the run identity changes or a switch precedes the next work, and times a reply after a switch with no new prompt from the switch. App only; no wire change. A case table in the turn timing suite fails before the change and passes after. README overview and onboarding are unchanged.

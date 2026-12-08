### Fixes

- A collapsed "Task notification" line shows the notification's summary instead of the raw `<task-notification>` tags.

## Maintenance review

Revises "Machine turn lines" in the interface inventory: a task notification previews the summary the daemon stores as the row's label, so stored rows of any age read cleanly. App only; the daemon still keeps the raw notification as the row's text for the expanded card. A case in the stream presentation suite fails before the change and passes after. README overview and onboarding are unchanged.

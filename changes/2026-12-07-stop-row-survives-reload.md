### Fixes

- After a page reload or reconnect, a usage-limit stop, or any other turn error, no longer disappears into Claude's reply before it. The usage-limit notice stays visible.

## Maintenance review

Revised "Automatic resume after usage limits" in the customizations inventory. The daemon gives system-error rows a random `system-error-<uuid>` message id. The app never joins a row that starts with the daemon's "[System Error]" marker onto the previous assistant message, which covers rows already recorded without an id. Fork and rewind do not treat these ids as provider anchors. No protocol change. README overview and onboarding are unchanged.

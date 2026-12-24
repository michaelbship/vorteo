### Fixes

- Switching accounts right after a failed turn no longer stops with "The thread's settings changed" when nobody changed them.

## Maintenance review

A thread's reported model, thinking level and mode were refreshed when the reader of a turn reached its end, not when the turn ended. The message queue reads a little behind, because it saves the message's acceptance first, so a turn that failed at once left a late refresh. That refresh could overwrite a setting chosen in between, or change the settings while an account switch was being prepared, and the switch was refused. The refresh now starts when the turn ends; the reader still waits for it.

Tests: a new case holds the reader back until the switch has read the settings; it fails without the change. The case "recorded-context recovery keeps the thread settings", which failed now and then for this reason, is unchanged. One neighboring test now waits for the last save before it deletes its folder. No inventory entry changes. README unaffected.

### Fixes

- A Claude thread whose saved conversation is gone no longer shows the refused message as sent, and opening it no longer shows a raw "Claude stopped unexpectedly" error: the send is refused before anything is recorded, and the thread does not start a Claude process only for it to fail.

## Maintenance review

Updates "A Claude thread whose saved conversation is gone". The check now runs on the shared send path once the thread is loaded, where a held Codex thread is refused, and before Claude is started to list commands; the check at the turn start stays for runs that do not use the send path. A provider without the check adds no wait to a send or a turn start. Found by the browser check of the first change.

### Fixes

- Notes on open questions now belong to one answer. Each answer button has its own note button beside it, and the box opens under that answer with a Send that names it, so you choose first and then add words. Answers the agent marks as needing words, such as Change, end in "…" and open their box instead of sending without them. Other answer opens its own box in place, and a tick-box question's note sits beside Send selection.

## Maintenance review

Open questions inventory entry revised: per-answer note buttons and boxes replace the shared Add note box under all answers, choice options can be marked `needsNote` (refused on tick boxes), and the daemon tells the agent when an older app sent such an answer without words. No capability is needed: the mark travels only from daemon to app, older apps keep sending the answer alone, and the app sends nothing new.

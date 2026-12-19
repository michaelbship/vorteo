### Interface

- The Threads card header shows what its rows need, most urgent first (Needs you, Failed, Working, Waiting, then a muted done count), instead of a finished-over-total fraction; a folded card keeps the two most urgent. Waiting rows show the hourglass with the reason on hover; Needs you and Failed rows sort oldest first.
- Journal, Background work, Previews, Goal, Queue, Build queue and the global cards use the same header pills.
- Card headers no longer overlap in a narrow right panel: the strip drops its muted count and shortens labels before it would crowd the title or the buttons.

## Maintenance review

Scope: a `triage` slot and width-bounded layout in `CardDisclosure`; header summaries for the Threads card (`track-presentation.ts`, `row-group.ts`, `select.ts`: wait reason, unfinished workers below) on the existing Threads card, keeping its title, its whole-workspace scope, its "Current" mark and its icon-only Clear; the other cards' headers; `StatusIcon`, the card row order and tint and the composer track mark accept Waiting. The shared strip arrives with PR D (a stand-in commit precedes this one). Tests cover the row order, the header summary and row grouping, and which pills and done count the header shows open and in a tile, through the strip's pure fit function (no component mounting). The Open questions card header (PR D), the removed System card, the theme's hairline frames and a 493-line geometry test are left out. Bulk archive from the Threads card, and its tests, are the next, separate commit. Added the "Card headers that count by urgency" inventory entry.

The worker selector keeps active usage holds out of Clear finished and shows supervisor review as the wait reason. The existing tests cover active and resolved usage holds, other failures, and quiet supervisor review.

Rows with no active quota hold keep their existing shape.

The shared action group keeps the test identifier and theme styling on the same view.

The existing attachment-summary fixture supplies the clock icon used by the shared status mark.

The attachment-summary fixture includes the shared Setup & skills heading icon.

### Features

- Open questions are listed oldest first everywhere, with a live "Asked" time.
- The global Open questions card has a Next button that opens the thread with the oldest waiting question.
- On desktop only one question card is open at a time, and a thread's card folds away when its last question is answered.
- Questions a parent thread is reviewing show "Under review by" in the chat with an Answer now choice; a parent's answer reads "Answered by".
- Answers can carry photos and screenshots, pasted, dropped or picked, on the web and the phone.

## Maintenance review

Built on this repository's global card, "All open questions" modal, notification modal and update item, all kept; the card gains only the Next button beside its expand button and the one-open-card rule. In the "All open questions" modal, each card's own details row (position, kind, link badge, picture count, timed default) gives way to the shared details strip every question card now shows, which carries the position; the outline rail adds the "Asked" time. FIFO ordering replaces the "most blocked first" thread order (`global-model.ts`). New: `question-meta.tsx`, `single-slot.ts`, `escalation-ui.tsx`, the answer photo controls, and `agent-stream/card-triage-strip.tsx`, which the thread card header uses (with the measured widths added to `CompactCountBadgeContext`). The app keeps `triageQuestions` from snapshots, the replica cache and summaries, and counts them as a recorded wait. Wording changes and the safety-stop and one-tap-accept parts of the same source files belong to the interface pull request and are not included. Tests: app model, single slot, triage strip and global model units. Inventory updated; README overview unchanged.

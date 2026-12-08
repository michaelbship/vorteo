### Fixes

- Words typed in an answer's note box now go with that answer however it is sent: its Send, the answer button itself, or Select in the picture view. Long answer labels wrap instead of pushing the note button off the card, only the card you tapped takes the cursor when a box opens, the note button has a full touch target and more room beside its answer, moving to another box keeps your words, and Escape closes a box.

## Maintenance review

Open questions inventory entry revised for the independent review of per-answer notes: typed words travel with their answer from every send path, the opener card alone focuses the box, labels wrap, agent-written ellipses are dropped from answers that send in one tap, and the older-app fallback carries a dated `COMPAT(agentQuestionNeedsNote)` tag documented in protocol compatibility.

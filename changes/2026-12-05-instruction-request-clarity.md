### Improvements

- Agent instruction change requests in Installation controls now say in plain words what is asked and which setting it changes, separate what Vorteo confirmed (the sending environment) from what the agent typed (its name and reason), and show the instructions once with added and removed lines marked in place instead of repeating the text as a change list, a proposal and the current value.

## Maintenance review

Interface only. The request review moved out of `panel.tsx` into `instruction-request-review.tsx`; the panel keeps the Reject and Apply actions, their test IDs and the decision path, so approval still binds to the reviewed text's hash. `instruction-diff.ts` now returns every line marked kept, added or removed, and empty instructions have no lines, so a first-time addition no longer reports a removed blank line; the existing diff cases run against it and two cases cover in-place context and the empty start. Updated the System status and restart controls inventory entry. Checked in a browser render at 1100 and 390 pixels wide for an addition, an edit, a Dev request, a removal and a stale request. No protocol, daemon or coordinator change. README overview and onboarding are unchanged. Not installed.

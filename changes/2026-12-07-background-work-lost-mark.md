### Fixes

- A lost row in the Background work card now carries the Failed mark instead of the amber Needs input alert. Lost work was cut off when the thread's runtime closed; nothing is asked of the owner.

## Maintenance review

Stacked on the Background work change. Only the mark changes: the row keeps its word "Lost" and its explanation, and the card's order is unchanged. Amber Needs input means the next move is the owner's, such as an approval or a question; a lost background command is work that did not finish, which is what the failed mark already says for a command that exited with an error. A new case table in `background-work/model.test.ts` covers every status; its lost case fails without the change. Updates the Background work entry in the customizations inventory. No wire change. README overview and onboarding are unchanged. Not installed.

### Improvements

- The Tasks card reads as a plan: a step an open question is waiting on comes first, the steps still to do keep their order, and done steps fold behind one line while work remains. Edit mode keeps the plain order for dragging.

## Maintenance review

Interface only, with no wire change: the card reads the thread's open questions, already in the agent snapshot, to see which steps they hold up. Outside edit mode, unfinished steps named by an open question lead, the rest of the unfinished steps keep the plan's order (the agent's or the owner's drag), and two or more done steps fold behind a "N done" line, using the same track row as the sub-agent fold, while anything is unfinished; a finished plan, or a single done step, is shown as before. Edit mode is unchanged, so reordering still sees the true order. Icons, badges, the Clear completed button and its place are unchanged. Done steps inside the fold keep the plan's order: ordering them newest first needs completion times the daemon does not record yet. One case table in a new `plan-order.test.ts` covers the arrangement and the fold rule; it fails without the change. Updates the Thread checklists entry in the customizations inventory. README overview and onboarding are unchanged. Not installed.

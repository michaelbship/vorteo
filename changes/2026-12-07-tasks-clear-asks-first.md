### Improvements

- The Tasks card's Clear completed button asks before it deletes completed tasks, as deleting one task already does. It stays in the card's heading and still deletes for good once confirmed.

## Maintenance review

Interface only. The Clear completed action opens the app's existing confirmation (`confirmDialog`, destructive) with the number of completed tasks; Cancel keeps every task, and Delete runs the same guarded deletions as before. The design guide asks for a confirmation before destructive acts, and the task editor already confirms a single delete. The existing manual checklist browser case now expects the question, declines it once to show nothing is deleted, then accepts it; the earlier broom press in the same case accepts it. Updates the Thread checklists entry in the customizations inventory. No wire change. README overview and onboarding are unchanged. Not installed.

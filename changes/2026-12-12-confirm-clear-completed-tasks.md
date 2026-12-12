### Fixes

- The Tasks card asks before deleting completed tasks and shows how many will be removed.

## Maintenance review

Interface only. The Tasks card uses the same confirmation as single-task deletion. The batch guards each delete with the task the user confirmed and adjusts dependency links as earlier deletes succeed. The regression test reproduces a replacement reusing a later task's ID. The checklist inventory documents confirmation.

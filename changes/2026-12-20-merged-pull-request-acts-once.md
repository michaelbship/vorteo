### Maintenance

- With thread folders on, a merged pull request archives its worktree's threads once. A thread the owner brings back or starts at the merged head is not archived again.

## Maintenance review

The thread path recorded nothing after it acted, and the merge watcher kept its open pull request latch, so every later snapshot of that folder ran the rule again. `archiveThreadsIfSafe` now returns an outcome: not eligible, kept because one is working, a failed archive, or archived. The watcher drops the latch only on "archived", and keeps retrying while threads are kept. The thread path's tests read the outcome (K17, K20), and the watcher's suite gains K23. Revised the worktree inventory entry. README overview and onboarding are unchanged.

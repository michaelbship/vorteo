### Maintenance

- With thread folders on, a merged pull request archives only its record's own threads. It keeps all of them while any thread in the whole worktree, a live thread not yet stored, or an internal child is working or waiting.

## Maintenance review

Edge cases of the merged pull request path:

- The merged path judges "inside" against the worktree's whole folder, but archives only threads filed in the record itself, so a sibling record's threads stay.
- "Working or waiting" now also covers: a thread stored as initializing; an answer not yet delivered; a pending Codex question on an unloaded thread; a run or a permission response in flight; a busy internal child; and a busy live thread that storage does not list yet. A state that cannot be read counts as working.
- Every check, the ownership read included, runs inside one `try`, and the switches are re-checked on entry.
- The thread path's suite gains K26 to K32.

Revised the worktree inventory entry. README overview and onboarding are unchanged.

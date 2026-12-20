### Maintenance

- Add the Host's check for releasing a worktree once its last thread is archived. Nothing calls it yet, and it stays off unless the Host files threads in folders.

## Maintenance review

New module `thread-worktree-release/release.ts`. It archives a worktree's record through the existing `archiveByScope` path only when every check passes. The worktree must be active, a worktree, not protected, not retained by a factory, and made by Vorteo. No unarchived thread may work inside it, read twice around a fresh git read. Its changes must be clean and pushed, with an unknown value counting as not pushed. Any other answer keeps the worktree, and no check throws. One test file covers each kept reason and the release. Added an inventory entry. README overview and onboarding are unchanged.

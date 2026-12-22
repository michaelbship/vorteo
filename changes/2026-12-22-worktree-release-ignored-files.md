### Fixes

- Archiving the last thread in a Vorteo-made worktree no longer deletes files that Git ignores, such as a `.env`, a local database or notes. The worktree stays while it holds an ignored file that exists nowhere else. Installed packages, build output, caches, and copies that match the main checkout do not hold it back.

## Maintenance review

"Clean" came from `git status` without ignored files, so the release in `thread-worktree-release/release.ts` could remove them for good. The new `ignored-files.ts` lists ignored files with Git and allows the release only when each one lies in a wholly ignored directory with a generated name, is a symbolic link, or has the same bytes at the same path in the main checkout. It follows no link while comparing. It stops at 10,000 entries or 32 MB of compared files. A list, read or comparison that fails, and a worktree with a filled submodule or a nested repository committed as a link, keeps the worktree. Logs name the reason only; an error that may name a file is at debug level. Twelve cases against real Git repositories were added to `release.test.ts`; eight fail without the change. An explicit archive of a workspace is unchanged. The inventory entry is updated; the README overview is unaffected.

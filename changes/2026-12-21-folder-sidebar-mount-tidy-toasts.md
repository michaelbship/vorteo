### Fixes

- No folder sidebar toast covers a thread archive's Undo any more. Kept folders, failed names, errors and every tidy report wait for it, in the order they were asked for. A tidy toast still waiting behind it takes its own report.
- The tidy dialog no longer stays invisible and stuck when opened while tidy cannot decide. It says why, can be closed, and lists the folders once tidy can decide.
- "Undo last tidy" keeps its record when a daemon would not take a name back, so a second try can finish.
- A folder dialog left open while the Host stopped filing threads no longer comes back when folders return.

## Maintenance review

Edge cases of the mounted sidebar's tidy, toasts and dialogs. `list/toast-wait.ts` holds one queue for every folder toast (`createArchiveToastQueue`, `archiveAwareToasts`, `showHeld`); `showAfterPendingArchives(show, ports?)` keeps its signature. The tidy dialog's start failure (`onTidyApply`'s `.catch`) goes through `archiveAwareToasts` too. The dialog's `onApply` answers "started" or "busy" at once, so the browser test's stand-in returns "started". `list/folder-requests.ts` gains `closeFolderRequestsUnless`, called from `FolderSidebarDialogs`. The "Folder sidebar tidy controls" inventory entry names the new rules. The tidy dialog's browser test stands in for the shared modal sheet, as `profile-switch/confirm-sheet.browser.test.tsx` does, so it covers what the dialog draws. README overview and onboarding are unchanged.

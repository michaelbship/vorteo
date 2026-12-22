### Features

- Add the move-to-folder picker and undo. The picker checks that the destination still exists and waits for a thread's move before offering Undo. The search field uses the same typed web outline width as the shared picker. The selected destination is announced on web.

- Verify move and Undo through a typed action port.

- Use the sidebar's drawn parents for move destinations. Choosing a thread's current folder records the choice without offering Undo.

## Maintenance review

Updated the folder sidebar inventory. The README overview and onboarding are unaffected because this work adds components and rules for the upcoming sidebar.

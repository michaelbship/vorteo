### Fixes

- The start sheet opened from a folder holds a send only while that folder was made on this device and has not reached the Host, the same wait a filing has. Other unsent sidebar edits, or a sidebar that is not yet synced with nothing queued, no longer hold it.

## Maintenance review

`folderCreations.holds` says whether a folder made here is still unsent, and the start sheet's hold reads it for the folder it files into. One row in `create-before-file.test.ts`. Revised one sentence of the folder sidebar starting-place inventory entry. README overview and onboarding are unchanged because the folder sidebar is not mounted yet.

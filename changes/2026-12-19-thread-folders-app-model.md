### Features

- Add the app's model for filing a thread in a folder, with no screen yet. The app reads which folder a thread shows in with the protocol's one filing rule, so an empty folder label means the owner put the thread at the top and a thread with no label shows in the folder made for its workspace or project.
- Moving a thread writes one label on the daemon that runs the thread and sends nothing to the sidebar host. It needs `threadFolders` on the sidebar host only, so a thread on an older daemon can be moved too; that daemon does not reserve the label, which is recorded as a known limitation. Once the folder sidebar's tree exists, only its folders are move targets.
- Add the rule that decides where a new thread starts: the path picked in the start sheet, else the folder's preferred place, else the nearest folder above that has one, else the starting place of the daemon the sheet targets. A place on another daemon is passed over and reported, never used.
- Nothing is written until the sidebar host's own state has arrived.

## Maintenance review

Added the "Folders that hold threads: app model" inventory entry. No component or screen changes, and today's sidebar draws every thread where it did. README overview and onboarding are unchanged.

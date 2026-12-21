### Features

- Threads in the folder sidebar are drawn with the existing sidebar's thread line, so they look and explain themselves the same way. The thread's place and its menu sit beside the line, outside its button, so pressing a control never opens the thread.

## Maintenance review

Added the "Folder sidebar thread line" inventory entry. The existing `WorkspaceThreadLine` is used as it is: PR E already exports it, so `components/sidebar/workspace-thread-rows.tsx` is not changed. A browser test checks that the menu beside the line does not open the thread; it renders inside a query client, which the existing thread line needs since PR E. README overview and onboarding are unchanged because the folder sidebar is not mounted yet.

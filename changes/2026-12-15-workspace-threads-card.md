### Features

- A workspace that has threads always shows one. Opening a workspace with no tab (for example one that another thread created) now opens its most recently active thread instead of the New tab page.
- The Subagents card is now Threads, and lists every other thread of the workspace as well as the workers the open thread started.

## Maintenance review

- Scope covers `packages/app/src/stores/workspace-layout-actions.ts`, `packages/app/src/workspace-tabs/agent-visibility.ts`, `packages/app/src/subagents` (`select.ts`, `row-group.ts`, `track.tsx`), `packages/app/src/panels/agent-tracks.tsx` and the nine locale files. No daemon or protocol change.
- This narrows the 10 December rule that tabs are only ever opened by the user: it still holds whenever the workspace has any work tab. Only a workspace whose work area holds nothing but the New tab placeholder opens a thread, the first of the candidates the workspace already computed (its root threads, and threads that run in it while grouped under another workspace), most recently active first. A thread hidden in that workspace is passed over, a draft being written counts as a tab, and nothing opens before the thread list has loaded. The Explorer sidebar's own tabs do not count as work tabs.
- The card's extra rows are the threads the workspace shows as its own, read from the open thread's host, minus the open thread and its own workers. They open from the row. Archive, detach and Clear finished stay limited to the open thread's own workers, so a sibling or parent thread cannot be archived from another thread's card.
- Six tests that pinned the earlier behaviour (a discovered thread never opens) now assert the new rule, and three label expectations follow the rename. One new case covers the empty-workspace rule and one the card's rows.
- Verified: app typecheck, lint, and the app's store, tab, card, composer, panel and workspace-screen suites (1,196 tests). Not verified in a browser.
- Second commit, on the owner's rule: the card lists every thread of the workspace, the open one included, and is hidden while the workspace has a single thread. The open thread is marked "Current", leads the group its state puts it in, opens its own tab when pressed, and cannot be archived, detached or cleared from the card. The count stays finished over total and now counts the open thread like any other. From any thread of a workspace the card shows the same threads; only the marked row differs. After Clear finished leaves one thread, the rows go and the card stays only for Clear's result line until that is dismissed.
- Third commit: the open thread's row is now filled and edged in the accent colour, like a selected card, and its "Current" label no longer truncates when the title is long.

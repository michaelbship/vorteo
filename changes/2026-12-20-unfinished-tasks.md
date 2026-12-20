### Interface

- An idle thread with open tasks and nothing confirmed to wake it shows Unfinished, a quiet short list, in the sidebar, the hover card and the status key. A workspace or project folds it in just above Idle.
- Waiting means a confirmed wait: an unfinished Review item, an open task an owner question blocks, or a thread its creator is watching to finish. A blocked task alone shows Unfinished.

## Maintenance review

Scope: `taskState` in `review-wait.ts` beside the maintainer's review-wait helpers, which are unchanged; the thread row rule and creator-watch set in `workspace-agent-activity.ts`; the Unfinished state, word, mark and fold order in `sidebar-agent-state.ts`; the list mark in `status-mark.tsx`; hover and tooltip text; worker rows (`row-group.ts`, `select.ts`, `track-presentation.ts`), where only the shown state changes and Clear finished keeps its group; "Unfinished" in every language. Tests: a priority-order case table for thread rows and one for `resolveWorkspaceStatusState`; A's status key test lists the new state. Updated "One status language" and the design guide's state table. Adapted: a Review item stays a wait, as the maintainer's review-wait tests require. Tabs keep the five lifecycle states. The app cannot see other subscribers or live wake monitors.

### Interface

- A held workspace names the account that ran out and when it resets, as a thread row already does: in the workspace's hover card on desktop, and on the held clock's own hint where no hover card is shown. The account and reset come from the hold the Host reports for the workspace, so a workspace shown as held only through one of its threads may show the plain word.

## Maintenance review

Scope: the held row in the workspace hover card (`workspace-hover-icon-rows.tsx`, which follows the row's held clock before threads load and falls back to the plain word without a summary), and `sidebar-workspace-row-content.tsx`. On desktop the row sits inside the hover card, which replaces mark tooltips, so the card carries the summary. The row's held mark (`HeldWorkspaceStatus`) and the ordinary indicator share one hint path, `resolveWorkspaceStatusHint`, which reuses `useQuotaHoldSummary` from the usage-limit work. Adapted to this code: the row entry carries only `usageLimitHeld`, so the hint reads the workspace's `quotaHold` from the session store, only while the held mark is explained. That keeps the sidebar entry and its equality check unchanged. No test: no existing table resolves these hints without mounting, and the summary text is already tested in `usage-limit/model.test.ts`. Updated "Threads held at a usage limit".

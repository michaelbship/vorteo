### Improvements

- A thread held at a usage limit shows an amber clock instead of the idle dot or a red failure cross, with its account and reset time on hover. Its row stays calm, because it continues by itself.
- An idle workspace whose root thread is held shows the same clock, even before its threads load.

## Maintenance review

Protocol, server, client and app. `hasActiveUsageLimitHold` and the optional `quotaHold` on workspace descriptors (COMPAT(workspaceQuotaHold)); the Host computes it, sorts a held workspace between Ready and Idle, and stops counting a held thread or worker as failed. In the app the held clock is a display state beside Waiting (word, mark, key entry), so the sorting buckets are unchanged; the thread line's hover names the account and reset time in all nine languages, and a workspace row shows the clock from the Host's `quotaHold`. The clock uses the existing warning dot colour, as an outline that keeps its colour on a calm row; a held theme colour comes with the theme change. The earlier version also drew the clock on sub-agent cards, tabs, hover cards and collapsed projects; those surfaces belong to the interface change that rebuilds them. Inventory: "Threads held at a usage limit" added. README unchanged.

The held-summary browser test loads the English tables, because the summary's words now come from the translation tables.

The held-summary browser test checks that a summary exists and names the account once the provider list arrives, not its wording. COMPAT tags carry the date this change adds them. `hasActiveUsageLimitHold` lives in the Zod-free `usage-limit-hold.ts` (re-exported from `usage-limit.ts`), so the daemon client and the worker rules still load without Zod or message schemas.

The status-key test checks that Waiting and the usage hold have their own entries beside Idle without changing the sidebar’s status groups. The existing Factory card test supplies the clock icon through its icon fake.

### Fixes

- Sidebar queue and sub-agent badges share one grouping of a host's threads, and provider children are counted for every parent in one pass instead of once per workspace row. The chat panel no longer re-renders on checklist, sub-agent or plugin pill updates that only its tracks show. Factory views follow project names, agents and workspaces instead of every chat write.

## Maintenance review

Updated the sidebar inventory. Counts, badge visibility, queue watches and provider child list requests are unchanged; a queue still belongs to the workspace its thread is recorded in. The overview and onboarding are unchanged.

### Fixes

- Clear finished on the Subagents card no longer archives failed workers or hides failed provider sub-agents. A failure stays in the track until the owner opens it, archives it or dismisses it from its own row.

## Maintenance review

Behavior change to the Subagents card's Clear finished action: managed workers are archived only when idle, and provider-owned rows are hidden only when completed or canceled, both when the button is offered and again when it runs, so a worker that fails between render and click is skipped. Per-row archive and dismiss are unchanged, so a failed child can still be put away on purpose. One new case in `archive-finished.test.ts` covers a failed managed worker, a failed provider row and a worker that failed after render; it fails without the change. Two existing expectations that encoded the old behavior changed: the sequential-progress case now uses an idle second worker, and the finished-count case expects failed rows to be left out. Updates the Archive finished paragraph in `docs/agent-lifecycle.md` and the Workers stay with their task entry in the customizations inventory; that entry appears eight times after earlier merges and only the current copy, under Goals, queues and supervised workers, was edited. No wire change. README overview and onboarding are unchanged. Not installed.

### Fixes

- A thread that is idle while it waits on a background shell, monitor or subagent is now told to check on that work after an installation restart. The restart ends the work with the provider process, and the thread previously stayed asleep until someone opened it, because only threads with a turn in flight got a continuation.

## Maintenance review

- Scope covers `packages/server/src/server/agent/agent-manager.ts`, `packages/server/src/server/message-queue/service.ts` and `docs/agent-lifecycle.md`. The tracked restart continuation gains a second prompt for an idle, non-hosted agent whose provider last reported running background work. No wire schema, stored record or setting changed.
- Not covered: a provider that reports no background work list, and a daemon crash outside a tracked restart.
- A cancelled restart withdraws the prompt. Internal agents and controller-managed executions are never prompted, and the prompt's wording stays true if a turn started under the hold keeps it past a cancellation.
- Verified locally with the focused agent manager and message queue tests, typecheck and lint.

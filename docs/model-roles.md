# Model and role guidance

A living record of how providers, models and reasoning levels have performed in coordinator, builder, reviewer and automatically dispatched roles, such as Factory roles, the build role and scheduled operational agents. It records findings, not rankings: a model that suits one role can be the wrong choice for another, and most entries rest on a few observations, so each says what its evidence is and how far it reaches. The owner's explicit choice always takes precedence.

## Observed fit by role

### Coordinators

A coordinator spends its turns absorbing messages from workers and from the owner. A provider that can take a new message while a turn runs lets worker reports and owner questions join the current turn instead of waiting for it to end.

- **Claude and Codex** accept a message mid-turn, which suits coordinators that supervise more than a few workers.
- **Antigravity, including the Neon orchestrator models,** takes a message mid-turn only while the turn waits on background tools; otherwise the message waits for the turn to end. Vorteo no longer cancels the running turn to deliver a worker message, and queued owner messages go first at each turn boundary. An Antigravity coordinator has fit best when its planning matters more than its response time, with three to five active workers.
- **Pi and OMP** accept mid-turn messages, but their acknowledgement is ambiguous, so some deliveries wait for the turn to end.
- With any provider, workers that send one finish report rather than progress messages cost the coordinator less attention, and on Antigravity fewer turns.

### Independent review

- A reviewer from a different provider family than the author has caught defects a same-family review missed, especially in concurrency, ordering, shutdown and security changes (see the 2026-12-03 entry).
- Reviews have worked best when given the exact commit, the diff range and what to try to break, and repeated after each fix until they approve that exact commit.

## Provider behavior that affects roles

| Provider    | Message while a turn runs                                                                | Effect on coordinator roles         |
| ----------- | ---------------------------------------------------------------------------------------- | ----------------------------------- |
| Claude      | Joins the running turn                                                                   | Suited to busy coordinators         |
| Codex       | Joins the running turn                                                                   | Suited to busy coordinators         |
| OpenCode    | Joins the running turn                                                                   | Not yet assessed as a coordinator   |
| Pi, OMP     | Joins, but the acknowledgement is ambiguous; some deliveries wait                        | Not yet assessed as a coordinator   |
| Antigravity | Joins only while the turn waits on background tools; otherwise waits for the turn to end | Slower to react; small worker teams |

The source of truth is each provider's `steerActiveTurn` support in `packages/server/src/server/agent/providers/` and, for ACP providers such as Antigravity, `deferTurnOnRunningTools` in `packages/plugin/src/server/acp-internal/connection.ts`. The Antigravity row may change once the Antigravity CLI supports ACP v2 `state_update`, which the provider marks as the point to remove its current workaround.

## Findings

Newest first. Each entry names the role, the model and reasoning level, the evidence and how much weight it can bear.

### 2026-12-03: Antigravity coordinator lost its work to worker messages

- **Role:** coordinator of about ten builders.
- **Model:** Antigravity Neon orchestrator.
- **Evidence:** live incident and code inspection. Each worker message that arrived mid-turn cancelled the coordinator's turn and started a new one, so it repeatedly lost its place. With workers reporting continuously the thread was almost never idle, so queued owner messages, which are delivered only to an idle thread, waited up to 2 hours 40 minutes.
- **Outcome:** Vorteo now holds such messages until the turn ends and gives queued owner messages priority at each turn boundary. A first version still replaced turns longer than 15 minutes, which a live check caught on a 16-minute coordinator turn; the follow-up removes that limit. The coordinator still reacts one turn later than a Claude or Codex coordinator would.
- **Weight:** high for the mechanism, which the code shows. Response-time cost under the fix is not yet measured.

### 2026-12-03: Neon orchestrator planning

- **Role:** coordinator.
- **Model:** Antigravity Neon orchestrator.
- **Evidence:** owner report. The owner found its orchestration and planning judgment strong.
- **Weight:** one owner's experience on one project. Not compared against other models in the same role.

### 2026-12-03: cross-provider review of concurrency code

- **Role:** independent reviewer.
- **Models:** Claude Opus 5.5 (general reviewer) and Codex GPT-6.2 Astra at high reasoning.
- **Evidence:** two pull requests. Over eight rounds, Codex found ordering, starvation, wait-scope, deadlock and priority defects in agent message delivery, starting with code the Claude reviewer had approved. Some later defects came from the fixes themselves. The reviewers had different prompts and word limits.
- **Weight:** one task with uncontrolled conditions. Supports a second provider family for concurrency review; does not rank the models.

## Not yet assessed

- Builder roles: which models finish scoped implementation tasks with the fewest review rounds.
- Reasoning levels: when higher reasoning pays for its cost in coordinator and reviewer roles.
- OpenCode, Pi and OMP as coordinators.
- Response time of an Antigravity coordinator under the 2026-12-03 fix with many workers.

## Entry format

Each finding records the date, role, model and reasoning level, the evidence type (code, live incident, owner report or controlled comparison) and its weight. The observed-fit sections change only when an entry supports it, and name that entry. Corrections are made in place with a note.

This repository is public, so entries leave out account names, thread and agent IDs, hostnames, project names and anything else that identifies a deployment.

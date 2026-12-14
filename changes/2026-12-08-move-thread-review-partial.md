### Fixes

- A thread move whose artifact step fails is now reported as a move that happened, with the artifact failure beside it, and asking again for the same destination repeats only that step. Before, the caller saw an error for a thread that had moved and could not repair it.
- `move_agent` reports every thread's outcome, including unexpected errors, the refusal code and the artifact counts, so one failure no longer hides which threads moved. Its description now says what does not follow a thread.

### Maintenance

- `agent.move.request` accepts an optional `callerAgentId` for clients that act for a thread.

## Maintenance review

Review fixes for "Moving a thread to another workspace" under Incomplete integrations and for the "Moving a thread" section of the protocol compatibility guide. One new optional request field on a message that has not shipped; no stored-record change. README overview and onboarding are unchanged.

### Features

- A saved profile's changes can be checked against, and applied to, the threads already started on it, running or stored: custom instructions, skills, helper team, reserve policy, and the effort and permissions of each thread's own model line. The thread keeps its model and history.

### Fixes (built in, from an independent review)

- A running thread is only reported as updated once its provider reports the new mode, effort and features back; a feature the profile no longer sets is switched off, not skipped. What the provider cannot confirm is saved and applies when the session restarts.
- A batch asked for one profile skips a thread that moved to another profile while it waited.
- Saving a changed reserve for a stored supervisor clears the previous usage reading, so its workers wait for a fresh reading before starting work.
- Another account's line for the same model never reaches a thread; only the thread's own line or a generic line does, as at launch.
- A thread another agent started cannot be raised above that agent by an update, also after it was detached. The check uses the access table's truthful assertions: an agent can answer such a thread's prompts, so a raise from read-only to an asking mode needs an unattended agent above it.

## Maintenance review

- Protocol and client: `agent.profile.apply_updates.*` behind `agentProfileApplyUpdates`, optional item fields; documented with a removal date. Server: `profile-updates/apply.ts` and `ceiling.ts` (new), the manager's update path inside the thread's lifecycle lane, the shared launch matcher (`genericEntryServes`).
- Tests: `apply.test.ts`; the ceiling case table in `agent-manager.test.ts` with the truthful rule (the row raising a read-only helper to an asking mode under an asking agent now refuses; its counterpart under an unattended agent is allowed); new cases for read-back, a batch whose thread moved profile, and account matching. The quota reserve policy keeps the existing field as it is.
- Inventory entry added. README overview and onboarding are unchanged.
- A change to a feature outside the access table is never treated as taking access away, so it is judged against the agent that started the thread.
- The ceiling table also covers a cleared mode, an agent that is not loaded, an account the settings do not know, a mode from another provider's table and a change to a feature outside the access table.
- A live update the provider refuses partway puts back what it already sent, so a refused update never leaves a thread with a wider mode or feature; the mode is sent last. A provider notice while putting a setting back is logged. A select feature the profile no longer sets goes back to the provider's default option instead of being sent as off.
- A setting the profile no longer sets is reset only when the provider describes how (a toggle goes off, a select to its "default" option); otherwise nothing is guessed and the change applies at restart.

### Features

- New threads and subagents that follow a saved profile use its model order and the owner's account order. The owner's explicit account choice still takes precedence. Factory launches, quota-reserved launches, and frozen workers keep their existing account handling.
- A new-thread schedule can name a saved profile. Each run resolves the profile when it fires and checks the selected account before sending the prompt. If the profile was deleted, the schedule reports why it could not start.
- When a saved profile changes provider family, its unreserved schedules use the new provider and model on the next run.
- Routed schedules keep their own instructions and MCP servers. Provider options carry across accounts in the same provider family.

## Maintenance review

- The optional schedule target field is gated by `scheduleProfileId`. The client refuses an unsupported write and does not replay it on reconnect.
- Extended the existing launch, schedule service, MCP tool, protocol, and client tests. The cases cover route selection, owner consent, pinned launches, saved schedule settings, deleted profiles, and reconnects.
- Updated protocol compatibility and the customizations inventory. The README overview and onboarding are unchanged.

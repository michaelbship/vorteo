### Fixes

- A label resend could be skipped after a move or attention change of the agent had failed to save, leaving storage and other windows on the old state, and a resend waited for every agent's queued saves, so one slow save delayed label writes and lifecycle actions on other agents. A resend is now saved and broadcast after any failed save of the live agent until its state is broadcast, and it waits only for that agent's queued saves.

## Maintenance review

Daemon label write path and agent save failure handling only, with no wire or settings change; the feature inventory, README overview and onboarding are unchanged.

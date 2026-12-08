### Fixes

- A Claude thread loaded from its transcript, after a restart, a refresh or an import, shows a usage-limit stop as its own stop row again, instead of Claude's own "You've hit your … limit" sentence as an ordinary reply.

## Maintenance review

Revised "Automatic resume after usage limits" in the customizations inventory to say stops rebuilt from a Claude transcript show as stop rows. Daemon only: the Claude history converter turns Claude Code's stored rate-limit reply back into the stop row the live path records. A test pins the replayed row's text to the row the live path records, so the two cannot drift. No protocol change. README overview and onboarding are unchanged.

### Fixed

- ACP provider plugins that declare an unattended mode now open on an agent that reports no modes. Grok's session offers none, and opening one failed with "ACP session does not expose mode configuration" from the app, from `create_agent`, from the CLI and in provider inspection.

## Maintenance review

Shared code in `packages/plugin`, used by every ACP provider plugin. An agent that has never reported a mode gets its declared unattended mode without a native mode switch. An agent that has reported a mode in any form (a mode catalog, a config option in the mode category, or a current-mode update) keeps the earlier check against its declared native mode, including after its mode data disappears, and a mode first reported in a reply to a rollback after a failed configuration change counts too: the rollback stores each reply before restoring the cached list. Agents that expose modes behave as before. Cases were added to the existing ACP suite for the modeless start, for late and lost mode data, and for a mode reported during a rollback. The Grok session payload was read by hand from a signed-in Grok 1.0.116; a full Grok turn through the daemon is not verified. Updated the Grok inventory entry. The README overview and onboarding are unchanged.

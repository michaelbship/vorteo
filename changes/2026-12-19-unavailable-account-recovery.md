### Improvements

- A thread whose account is turned off or not ready shows a recovery card above the composer. It explains why, offers a compatible profile on a ready account, and links to Account settings.

### Fixes

- Turning an account on or off updates its closed threads in every open window at once, without a reload, and threads on plugin providers no longer stay unavailable once the plugin has started.
- `get_agent_status` and `list_agents` report a thread on a turned-off account as unavailable, as the app does.
- Switching away from a turned-off account always continues with the thread's recorded context, as the confirmation says.

## Maintenance review

Server and app. New `stored-agent-availability.ts`; `agent-updates-service.ts` gains `emitStoredAvailability`, which runs in the thread's update queue, rereads the thread and its workspace before sending and applies the badge-count refresh the stored-record path uses. Because stored-record publishing is ordered through the same queue upstream, an archive during a slow refresh is sent after it; the refresh skips the archived thread, and the test reflects that order. The recovery card uses the existing surface, border and shadow tokens instead of the separate depth tokens, which the theme change brings separately. Inventory: "Threads on an unavailable account" added. README unchanged. Strings in all nine languages.

The existing load-error recovery still opens for every load error the Host can recover from, with its profile picker; the account card is added beside it for an account that is turned off or not ready (`loadErrorRecovery`). The existing profile-picker browser spec runs as it was, with one added check that moving off an unavailable account stays on the same thread. Test fixtures use neutral account names.

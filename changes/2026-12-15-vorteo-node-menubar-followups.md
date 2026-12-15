### Improvements

- Add wider gaps at the four section breaks in the `Vorteo Node.app` panel (below the header, above **Pause Job Queue**, above Preferences and above the footer) and give the footer actions solid muted button backgrounds matching the cards, with the GitHub icon in the same muted tone as the text buttons.
- Make Preferences a collapsible section that remembers its state, move the Host state badge to the upper right of the Host card, and leave **Quit** as plain text.

## Maintenance review

- Scope is limited to `tools/vorteo-node/macos/VorteoWorkerMenuBar/Sources/VorteoWorkerMenuBarApp.swift`.
- Layout only; no daemon, local socket, wire or Host changes.
- Verified by building the app and running it as the M5 menu bar app for owner review.
- Review follow-ups from the menu bar pull request. The monitor no longer runs four `launchctl` commands every two seconds: it reads launchd state at launch, when the popover opens and after a toggle, and the status poll spawns nothing. `/local/status` reuses the power reading the scheduler's maintenance loop already took instead of running `pmset -g batt` per poll; a preference change still takes effect on the next status read. The auto-start toggle says "applies at next login or Node restart" while the loaded launchd job does not yet keep the Node alive. The disabled caption now claims only what was verified, `launchctl disable`, not the System Settings Login Items switch. The Host heartbeat marks a Node unreachable on the second miss, backs off a failing Node up to five minutes, logs the change, and no longer waits on a long audit sync. `docs/nodes.md` states that restarting a Node orphans its running jobs.

### Improvements

- Add wider gaps at the four section breaks in the `Vorteo Node.app` panel (below the header, above **Pause Job Queue**, above Preferences and above the footer) and give the footer actions solid muted button backgrounds matching the cards, with the GitHub icon in the same muted tone as the text buttons.

## Maintenance review

- Scope is limited to `tools/vorteo-node/macos/VorteoWorkerMenuBar/Sources/VorteoWorkerMenuBarApp.swift`.
- Layout only; no daemon, local socket, wire or Host changes.
- Verified by building the app and running it as the M5 menu bar app for owner review.

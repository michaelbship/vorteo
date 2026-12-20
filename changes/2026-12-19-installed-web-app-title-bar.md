### Interface

- Settings, Browser title bar, recognises full screen and says how to reach the title bar arrow in the installed app window.
- A basic installed app window (one installed while the manifest was unavailable) is told to reload, close and reopen Vorteo from its app icon. Each state has its own short status word instead of "Not available".

## Maintenance review

Scope: the display-mode detection in `window-controls-overlay.ts`, `browser-title-bar-row.tsx`, the new strings in every language, and `desktop-window.test.ts`. Added "Title bar settings by window type". The manifest's credentials attribute is the maintainer's own change on main, so this commit no longer carries it; the "Hideable browser title bar" entry gains one sentence describing it. Not verified in an installed app window: that needs a desktop browser with the app installed.

### Fixed

- Render trailing row actions in `ComposerTrackRow` as siblings outside the row `Pressable` so inline `SubagentsTrackRow` items no longer nest `<button>` inside `<button>`.
- Remove duplicate `send-to-factory` and `make-foreman` menu entries from `buildWorkspaceTabMenuEntries` so agent tab menus no longer log duplicate React key errors.

## Maintenance review

- Scope: `packages/app/src/composer/tracks.tsx`, `packages/app/src/subagents/track.tsx`, `packages/app/src/composer/tracks-panel.browser.test.tsx`, `packages/app/src/screens/workspace/workspace-tab-menu.ts`, and `packages/app/src/screens/workspace/workspace-tab-menu.test.ts`.
- Verification: Chromium browser tests for inline and popover `ComposerTrackRow` trailing actions (verifying zero nested buttons and independent click handling) plus unit tests for unique workspace tab menu keys and subagent track behavior.

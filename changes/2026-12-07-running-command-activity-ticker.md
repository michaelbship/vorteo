### Features

- Show a typewriter-style single-line summary of the most recently run command in the running turn activity bar to the right of the elapsed time counter (with matching spacing), rapidly deleting and retyping when each new command runs and respecting reduced-motion preferences.

## Maintenance review

Added `running-command-summary.ts` (current-turn latest tool/command summary extractor and typewriter/rapid-delete state machine) and `running-command-ticker.tsx` (`RunningCommandTicker` with `useRetainedPanelActive` gating, reduced-motion snap, monospace metadata styling, and web right-edge fade), wired into `RunningTurnFooter` in `turn-footer.tsx` and `AgentStreamView` in `view.tsx`.

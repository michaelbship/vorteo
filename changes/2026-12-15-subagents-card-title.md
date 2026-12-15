### Fixed

- Keep the sub-agents card's name visible. The labelled **Clear finished (N)** heading button left the heading too little room, so the heading hid its title. The button is now its sweep icon alone, with a tooltip reading "Clear finished (N)".

## Maintenance review

- Scope: `packages/app/src/subagents/track.tsx` and the one end-to-end assertion that read the count from the button's text, which now reads it from the accessible name.
- Interface only. The button keeps its test ID.
- Verified with the app typecheck and lint. Not verified in a browser; the end-to-end spec was edited but not run.

### Fixed

- Keep the sub-agents card's name visible in a narrow card. The labelled **Clear finished (N)** button left the heading too little room, so the heading hid its title; below 460 px of card width the button now shows its icon and count only, with the full label in a tooltip.

## Maintenance review

- Scope is limited to `packages/app/src/subagents/track.tsx`.
- Interface only. The button keeps its test ID and still contains the count, which the archive end-to-end spec reads.
- Verified with the app typecheck and lint. Not verified in a browser.

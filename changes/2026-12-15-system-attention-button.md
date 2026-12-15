### Changed

- "System needs attention" in the sidebar is a button again, not a foldable section. It shows the count and a right-facing arrow and opens the System health list. The waiting Vorteo update card returns to its previous place below Open questions, and the "Open System health" link and per-item lines are gone from the sidebar.

### Fixed

- Stop the waiting update card from overlapping an expanded Open questions or Live previews section in the sidebar. The card's measured height now comes out of the room those sections may take, so they scroll above it instead of running underneath.

## Maintenance review

- Scope: `packages/app/src/execution-installation/panel.tsx`, `packages/app/src/agent-stream/card-disclosure.tsx`, `packages/app/src/components/sidebar/global-cards.tsx`, and `packages/app/src/open-questions/global-card.tsx`. Removes `global-system-card.tsx` and its browser test `system-section.browser.test.tsx`, which covered only the removed section.
- Interface only. The saved `globalSystem` fold preference stays in the panel store schema so stored state still parses; nothing reads it now. The compact update layout and the per-section height cap added for the foldable section remain in place, unused by the sidebar.
- Verified with `session-host-review.browser.test.tsx` and `installation-update.browser.test.tsx`, lint, and the app typecheck.

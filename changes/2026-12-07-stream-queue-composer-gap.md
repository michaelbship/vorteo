### Fixes

- Remove the unused 64 px native bottom-fade clearance on web streams and match the desktop web transcript bottom padding (`16 px`) to the sidebar-to-composer gutter so the Queue card sits cleanly above the messaging card without excess vertical space.

## Maintenance review

Added `shouldReserveColumnFade` in `packages/app/src/agent-stream/bottom-overlay-inset.ts` so `COLUMN_FADE_HEIGHT` tail clearance is only reserved when `columns.split && isNative && !inlineCardsHost` (matching `<ColumnFade />` in `columns/layout.tsx`, since web uses a dynamic CSS scroll mask that shrinks to `0 px` at bottom scroll), and updated desktop `WebStreamViewport` bottom padding to `FLOATING_PANEL_INSET * 2`.

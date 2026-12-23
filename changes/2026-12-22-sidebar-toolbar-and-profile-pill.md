### Fixes

- Built-in floating themes keep a single-row upper-left sidebar toolbar instead of wrapping icons onto a second row or stacked narrow navigation rows.
- The composer profile selector pill now uses neutral active-theme surface and border colors (with theme-accent active popover controls) instead of green status colors.

## Maintenance review

Scope: `packages/app` UI only (`left-sidebar.tsx`, `home-links.ts`, `unified-composer-selector.tsx`, and unit test coverage). No server, protocol, or client runtime changes.

### Changed

- Draw the working ring smaller where it sits on an icon's corner (project icons, agent icons in tabs and lists): 8pt with its knockout margin, the footprint of the corner dot, instead of the full 12pt ring. Rings that have a slot of their own keep their size.

## Maintenance review

- Scope: `packages/app/src/components/status-ring` (a `size="corner"` option and its geometry) and `packages/app/src/components/status-mark.tsx`, which requests it whenever a mark is placed on an icon's corner. The two corner anchors re-centre through `getStatusRingOffset`, which now uses the corner frame.
- Interface only; no state, wire or daemon change.
- Verified with the app typecheck and lint. Not verified in a browser.

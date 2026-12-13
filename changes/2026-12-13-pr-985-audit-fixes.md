### Fixes

- Match resting and keyboard-focused sidebar workspace menu buttons to the row's current surface instead of painting a hover-colored box at rest.
- Avoid indenting or hiding sidebar toolbar buttons beside browser window controls when the development badge already renders a top chrome row above the toolbar.
- Wrap long sidebar empty-state button labels cleanly inside narrow expanded sidebars instead of letting unbroken words overflow the button bounds.

## Maintenance review

App UI and tests only; no daemon, protocol, or storage change. `SidebarWorkspaceMenuReveal` and `SidebarWorkspaceMenu` now paint their backdrop through `followRowSurface(theme.colors[backdrop])`, and callers pass the resting row backdrop directly instead of forcing `surfaceSidebarHover` over `surfaceSidebar`. `DesktopSidebarTopRow` disables beside-window toolbar layout whenever `children` (the development badge) renders the chrome row, and uses `SIDEBAR_TOUCH_CONTROL_HEIGHT` in the compact toolbar band height. `WorkspaceStatusIndicator` forwards the row backdrop (defaulting to `surfaceSidebar`) to `StatusMark`, and wraps `{ minWidth: titleWidth }` in `inlineUnistylesStyle(...)`. `SidebarEmptyStateCard` action labels (`empty-states.tsx`) add `minWidth: 0` and web `overflowWrap: "anywhere"` so long single-word translations stay inside buttons at the narrowest expanded sidebar width (`161px`). Updated test mocks in `forge-links.browser.test.tsx` and `open-questions-selection.browser.test.tsx` (`ToastViewport` and `useToastHost`) and `factory-card-lean-runners.test.tsx` (`CircleX` and `Hourglass`).

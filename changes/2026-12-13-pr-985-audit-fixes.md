### Fixes

- Match resting and keyboard-focused sidebar workspace menu buttons to the row's current surface instead of painting a hover-colored box at rest.
- Avoid indenting or hiding sidebar toolbar buttons beside browser window controls when the development badge already renders a top chrome row above the toolbar.

## Maintenance review

App UI only; no daemon, protocol, or storage change. `SidebarWorkspaceMenuReveal` and `SidebarWorkspaceMenu` now paint their backdrop through `followRowSurface(theme.colors[backdrop])`, and callers pass the resting row backdrop directly instead of forcing `surfaceSidebarHover` over `surfaceSidebar`. `DesktopSidebarTopRow` disables beside-window toolbar layout whenever `children` (the development badge) renders the chrome row, and uses `SIDEBAR_TOUCH_CONTROL_HEIGHT` in the compact toolbar band height. `WorkspaceStatusIndicator` forwards the row backdrop (defaulting to `surfaceSidebar`) to `StatusMark`, and wraps `{ minWidth: titleWidth }` in `inlineUnistylesStyle(...)`.

### Fixes

- Where a narrow window forces the sidebar rail, its Expand button and "Show project in sidebar" are disabled and say to widen the window, instead of doing nothing.

## Maintenance review

App only (`components/desktop-sidebar-layout.ts`, `components/sidebar/sidebar-width.ts`, `components/left-sidebar.tsx`, `components/sidebar/project-rail-preview.tsx`); no protocol, daemon, SDK or storage change. **Visible in every theme, narrow windows only; pairs with the narrow-window rail fix: take or drop the two together.** That fix shows the rail where an expanded sidebar would have no room (windows of about 500 to 576 pixels), so expanding there saved a preference but changed nothing on screen. `desktopSidebarHasRoomToExpand` states whether the window leaves room, the desktop sidebar provides it through `SidebarCanExpandContext`, and both actions read it: each is disabled and its label reads "Widen the window to expand the sidebar". At every wider width nothing changes. One case in the desktop sidebar layout test covers the rule and failed before. README overview and onboarding are unchanged. Source only; not published or installed.

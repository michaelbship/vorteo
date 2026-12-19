### Fixes

- In a narrow window, an explicitly expanded sidebar that has no room for its controls shows the rail instead of an expanded sidebar whose More button cannot be reached.

## Maintenance review

App only (`components/desktop-sidebar-layout.ts`, `components/left-sidebar.tsx`); no protocol, daemon, SDK or storage change. **Visible change in every theme, in narrow windows only.** Expanding the collapsed sidebar in a window of about 500 to 576 pixels resolved its width to 160 pixels or less (104 at 520), which the sidebar's width context already treats as the rail, while the body still drew the expanded toolbar: More had 14 of 30 clickable pixels at 520 floating, and none in a docked frame. `resolveDesktopSidebarCompact` now makes one decision from the resolved width: a saved collapse, or an expansion with no room past the snap width, shows the rail at the rail's width. At every width above that nothing changes. One case in the desktop sidebar layout test covers it and failed before. No inventory entry changes: this is the sidebar's own behaviour. README overview and onboarding are unchanged. Source only; not published or installed.

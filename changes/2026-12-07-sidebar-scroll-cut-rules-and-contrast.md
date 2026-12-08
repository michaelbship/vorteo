### Fixes

- Only draw horizontal rules at the bottom of the sidebar where a scrolling region actually overflows adjacent to other content (representing a cut line that content scrolls underneath), eliminating static lines in both the main sidebar and Settings sidebar when nothing is scrolling.
- Lower sidebar element contrast so Live previews and Open questions headings, Live preview titles, System needs attention, and sidebar action icon buttons all use the standard muted sidebar text color (`foregroundMuted`) at rest.

## Maintenance review

Updated `useSidebarListReach` and added `useScrollOverflow` so `SidebarFooterBlock` draws its single top cut line only when the list above overflows (`content > viewport + 1`), tracked per-section body overflow in `GlobalCard` / `SidebarGlobalCards` so inter-section and end rules appear only beneath actively scrolling section bodies, removed static footer rules from `useFooterLeadingRule` and `InstallationUpdateItem`, fixed `_web.color` overwrites where `...hoverStyle(...)` previously clobbered muted web icon button colors, and calmed `CardDisclosure`, `LivePreviewRow`, `InstallationUpdateItem`, and `SystemAttentionNoticeBody` text colors to `foregroundMuted`.

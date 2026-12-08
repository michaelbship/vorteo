### Features

- Plugin themes can set their own status colors, status-colored marks, project icon color, the system font and the derived tones the small palette could not express. Existing plugin themes look the same, and a theme that only adds fields still loads.

## Maintenance review

Plugin SDK and app only; no protocol, daemon or storage change. Added the "Plugin theme refinements" inventory entry, the optional fields in the plugin guide and public reference, and a note in the design guide. The parser now drops unknown fields at every level instead of rejecting the theme, and the reference says an older client fails the plugin's whole client entry unless `addTheme` is wrapped. Colored marks use the status family throughout, including the context meter's danger level. The selected plugin theme's slot keeps that theme's own typeface; plugin themes without `font` keep the app typeface they already rendered with. Two cases in the plugin theme test and one in the appearance test cover the defaults and one refinement mapping, unknown fields and the slot typeface. README overview and onboarding are unchanged. Source only; not published or installed.

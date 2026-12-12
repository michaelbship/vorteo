### Changes

- The plugin theme option that colors diff stats, CI and service footnotes, the merged pull-request glyph and the context meter is now called `signalMarks`. The plugin guide and reference say that thread state marks keep the built-in status mark colors, which a plugin theme cannot set yet.

## Maintenance review

Plugin SDK, app and docs; no protocol, daemon or storage change. Renames the unpublished optional `PluginThemeContribution` field `statusMarks` to `signalMarks` (values `muted` and `colored` unchanged) in the SDK contract, the theme parser and its test, and the built-in Classic themes, so the field's name matches the signal tokens it maps (`footnote*`, `glyph*`) and no longer suggests the agent-state status marks, which read the separate `statusDot*` band. No released client or plugin ever had `statusMarks`. Because the parser drops unknown fields, a theme that still sends `statusMarks` loads with muted signal marks instead of failing. The contract comment, the plugin guide, the public reference and the design guide's signal-token note now say that agent-state marks keep the built-in status mark colours and that a plugin theme cannot set them yet; the "Plugin theme refinements" inventory entry says the same, and the plugin theme fields fragment names the new field. README overview and onboarding are unchanged. Source only; not published or installed.

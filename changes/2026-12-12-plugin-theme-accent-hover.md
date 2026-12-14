### Features

- Plugin themes can set the primary button's hover colour on its own, so a theme with white button labels keeps them readable on hover without changing its accent text.

## Maintenance review

Plugin SDK and app only; no protocol, daemon or storage change. Adds optional `accentHover` to `PluginThemeColors` and an `accentHover` theme token, `tint.accentHover ?? tint.accentBright`, in both semantic colour builders; the primary button's `hoveredPrimary` paints it. Every built-in theme and every plugin theme without the field gets `accentBright`, so they render as before; `accentBright` keeps its other uses (dark-theme accent text, the model-upgrade checkmark, the pair-device shield, the Factory card title hover and the plugin logo gradient). Requested by the Classic themes design review: Classic Dark's white label on its `accentBright` hover was 1.93:1. A client with this PR's parser drops the field if it predates it; a client before this PR rejects any optional theme field, as already documented. One case in the plugin theme test covers the mapping and the fallback. Updated the SDK comment, the public reference's colour table, the plugin guide, the design guide's button note and the "Plugin theme refinements" inventory entry. README overview and onboarding are unchanged. Source only; not published or installed.

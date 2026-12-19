### Fixes

- A docked tab row's scroll fade ends in the row's own shade, a plugin logo no longer depends on how a colour is spelled, and declared card shadows show on iOS.

## Maintenance review

App, plugin SDK comment and docs; no protocol, daemon or storage change; nothing changes for any existing theme. Four small edge cases. The horizontal scroll fade gains a `workspace` backdrop mapped to `depthWorkspace`, which the docked main tab row uses, so a theme whose workspace shade differs from its sidebar colour shows no seam at the fade. The logo rule for a light theme without a built-in logo compares its accent text and accent as colours (case and digit count no longer matter), with a case in the plugin theme test that failed before. The declared depth shadows set `shadowOpacity` (1, or 0 when flat), which iOS needs because it defaults to zero; the colour still carries the alpha. `selectedTab` is documented as the floating frame's active tab: with a docked frame the active tab takes the thread shade by design, joining the thread below it (contract comment, plugin guide and public reference). README overview and onboarding are unchanged. Source only; not published or installed.

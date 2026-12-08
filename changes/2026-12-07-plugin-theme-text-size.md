### Fixes

- Plugin themes now draw chat text at the size chosen in Settings. On web they kept the theme's built-in content size, one size larger than the default setting, because the theme became active before the user's sizes were applied to it.

## Maintenance review

Interface only; no protocol, daemon or storage change. The appearance provider now writes a selected plugin theme into its reserved slot with the user's typography, content width and syntax palette already applied, then selects it, the same order the built-in themes follow. One case in the existing appearance test covers that order, and the Unistyles guide describes it. The inventory is unchanged: font size settings were already documented as applying to every theme. README overview and onboarding are unchanged. Source only; not published or installed.

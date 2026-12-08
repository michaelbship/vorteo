### Features

- Plugin themes can tint the selected sidebar row and the active tab, and give the cards on the right their own surface, so selection and groups stand out. Other looks are unchanged.

## Maintenance review

App and plugin SDK; no protocol, daemon or storage change. Two theme tokens are added with defaults equal to what they replace: `surfaceSelectedTab` (the active workspace tab, default `surface2`) and `surfacePanel` (the task cards, default `surfaceSidebar`); the active tab's knockout marks follow `surfaceSelectedTab`. A plugin theme's optional `selection` colour sets `surfaceSidebarSelected` and `surfaceSelectedTab`, and `panel` sets `surfacePanel`. Added the "Plugin theme selection and panel colours" inventory entry, the two rows in the public reference's colour table, a sentence in the plugin guide and the design guide's token list. One case in the plugin theme test covers the defaults and both colours. A browser check of two built-in appearances before and after found no change. README overview and onboarding are unchanged. Source only; not published or installed.

### Fixes

- A reload keeps the selected plugin theme instead of showing the default theme for a few seconds while plugins load.

## Maintenance review

App only; no protocol, daemon or plugin SDK change. The device's app settings gain an optional `pluginThemeSnapshot` (id, host, resolved name and contribution), validated on load, dropped when damaged and cleared by the Theme reset group. `resolveSelectedPluginTheme` prefers the live theme, paints the remembered copy only while its host's plugin catalog is loading, and drops it once the host answers without the theme or when the copy no longer validates. Added the "Plugin themes at startup" inventory entry and the startup paragraph in the plugin guide. One case in the settings storage test covers persistence and a damaged copy; one in the plugin theme test covers loading, live, answered, another id and a corrupt copy. README overview and onboarding are unchanged. Source only; not published or installed.

### Fixes

- A remembered plugin theme no longer stays on screen after its host is removed from the device or returns with a new id.

## Maintenance review

App only. An unknown host's plugin catalog reads as loading, so the remembered plugin theme painted indefinitely once its host was removed or came back with a new server id. `resolveSelectedPluginTheme` now also takes the device's configured hosts and drops the copy when its host is not among them; while the host list is still loading the copy still paints. The copy is validated with `safeParse` and built with the same guarded builder as live themes, so a copy this version cannot build is dropped instead of failing startup. The plugin guide and the "Plugin themes at startup" inventory entry say that a configured host that never connects keeps the remembered theme. The plugin theme test's snapshot case covers a host that is gone and a host list that is still loading. README overview and onboarding are unchanged. Source only; not published or installed.

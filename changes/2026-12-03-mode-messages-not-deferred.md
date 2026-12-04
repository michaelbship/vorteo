### Fixes

- A worker message that sets the coordinator's session mode is treated like an interrupt and is never held back, so it cannot deadlock a coordinator waiting for it.

## Maintenance review

Independent review of the no-replacement change found that a deferred message with a session mode could wait forever on a coordinator that needed it, and that checking the live mode before steering races a concurrent mode change. Messages with a session mode now skip deferral and keep the upstream path: switch the mode, then steer or replace. Finish notifications and ordinary reports carry no mode and still wait for the turn boundary. The interim same-mode shortcut and its fragment are removed. One delivery case covers the exemption. README overview and onboarding are unchanged.

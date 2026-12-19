### Features

- See a Reload prompt in the sidebar when Vorteo has changed since a browser tab loaded. The tab never reloads by itself.

### Fixes

- Tell an out-of-date tab or app to reload when it tries to switch a working thread's account, where it used to say only to wait for the turn.

## Maintenance review

A tab left open across a release kept the retired two-step switch dialog, so its switch on a busy thread was refused with advice to wait and the owner had no way to learn the tab was stale. Two changes. The web app now compares the interface it loaded with the one the installation serves: entry scripts for a published interface, the live checkout's commit for a Lab, which the coordinator stamps into the proxied page as a `vorteo-live-revision` meta tag. A difference that is still there twenty seconds after the tab first saw it shows a dismissible sidebar notice with Reload; nothing reloads automatically, and tabs loaded before this change cannot show it. The daemon also answers a plain switch on a busy thread from an owner app without the new `profile_switch_stop_turn` client capability with a reload request, keeping the `busy` code; agents, the CLI and current apps are unaffected. Review found that hiding and showing the tab inside those twenty seconds checked at once and counted as the second sighting, so a Lab tab could show the notice before Fast Refresh caught it up; the wait is now measured from the first sighting, and an early check waits out the remainder. The comparison rules, the wait and the refusal each have one case, and the proxy's existing owner case covers the stamp. The notice itself was exercised in an isolated Chromium run with a stubbed page fetch, not against an installed coordinator. The live dev guide gains an out-of-date tabs section and the compatibility guide records the capability. The refusal and the stamp need Host daemon and coordinator updates; the notice reaches a Lab through the live checkout and a Reliable installation with the next published interface. README overview and onboarding are unchanged.

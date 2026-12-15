### Fixes

- Question notifications can be turned on from a Lab installation's live interface: the live page's push worker is now served from the live checkout.

## Maintenance review

Maintenance review (2026-12-15): Found on the first install, the M5 Lab. In Live dev mode the proxy sends only pages, bundles, source maps and `/assets/` to the dev server, so the content-named push worker fell through to the static interface, which only has the files of its last publication and answered with the app page; registering the worker would then fail. The proxy's asset rule now also admits exactly `/push-worker-<16 hex>.js`, under the same owner-session and raw-path checks as the other assets; the proxy case covers the owner, a visitor and lookalike paths. A failed worker registration now reports its own reason in the switch instead of a connection message. A Reliable installation was not affected, since its published export contains the worker. Updated the proxy paragraph in the live dev guide. Needs a Host daemon update on a Lab; the interface part reaches a Lab through the live checkout. README overview and onboarding are unchanged.

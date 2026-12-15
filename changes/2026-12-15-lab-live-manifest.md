### Fixes

- A Lab installation's live interface now serves the web app manifest its page links, so installing Vorteo to a home screen from a Lab uses the current manifest.

## Maintenance review

Maintenance review (2026-12-15): In Live dev mode the proxy sent the content-named manifest, `/manifest-vorteo-<12 hex>.json`, to the static interface. When the manifest was regenerated after the last publication, the static interface answered with the app page; observed on the M5 Lab for the current manifest name on a request without an owner session, and the code takes the same route with one. The proxy's asset rule now admits that exact anchored pattern, beside the push worker's, under the same owner-session and raw-path checks; the proxy case covers the owner, a visitor and lookalike paths. The icons the manifest names are unchanged files the static interface already serves. Updated the proxy paragraph in the live dev guide; the customizations inventory and README are unchanged. Needs a Host daemon update on a Lab.

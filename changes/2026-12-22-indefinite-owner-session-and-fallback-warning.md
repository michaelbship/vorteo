### Features

- Make installation owner sessions effectively indefinite using a 400-day sliding window renewed on active page loads and bootstrap (throttled to at most once per day), while keeping explicit Lock revocation durable.
- Add prominent lower-right Non-dev fallback warning indicators across every Lab fallback state (`locked`, `safe`, `slow`, `starting`, `down`, `local`) with clear explanations, recovery steps, and in-place **Unlock for Live dev** so browsers never silently sit on a stale static bundle.

### Fixes

- Set a non-privileged returning-owner hint cookie (`vorteo-lab-known`) and expose opt-in `liveDevFallback=1` metadata on `/api/installation/owner-access` so locked Lab tabs show the fallback warning without leaking Lab status to unauthenticated visitors.

## Maintenance review

Updated `docs/live-dev-mode.md` to document the 400-day sliding owner session, returning-owner hint cookie, and Non-dev fallback warning states. README overview and onboarding are unchanged.

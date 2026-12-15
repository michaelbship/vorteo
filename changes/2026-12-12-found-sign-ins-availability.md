### Fixes

- Reading usage with the app closed no longer starts model discovery for other providers' own sign-ins; it only asks whether each one is available.

## Maintenance review

Follow-up to the found sign-ins change; `docs/providers.md` "Default enablement on installations" is updated. Usage paths that never ask for a catalogue (the background sampler, quota gate, plugin sources and governed reads) learn whether a found sign-in nobody chose is ready from its availability check alone, run once per provider and configuration with a timeout, instead of a full catalogue warm-up. A settled snapshot entry still takes precedence. One snapshot manager case fails on the previous commit: a cold daemon's usage lookup must find a ready Claude without calling Claude's or Pi's catalogue. README unchanged. Not installed.

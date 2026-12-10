### Fixes

- The web client re-sent the "open tab" label for a sub-agent tab on every agent update until the server's own update came back, which could snowball into tens of thousands of requests. It now writes each open sub-agent tab's label once from a single queue per host, retries a failed write with per-agent backoff, and no longer re-renders the workspace screen on unrelated agent updates.

## Maintenance review

Client-only change to how open sub-agent tabs are labelled, with two unit cases in the existing suite; the feature inventory, README overview and onboarding are unchanged.

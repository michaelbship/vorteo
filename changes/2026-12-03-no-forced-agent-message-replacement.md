### Fixes

- A child message waiting for a coordinator's turn no longer replaces that turn after 15 minutes. It waits for the turn to end, so long coordinator turns are never cut off and queued owner messages keep their place ahead of it.

## Maintenance review

A live check on an Antigravity coordinator showed the 15-minute fallback replacing a 16-minute working turn, with two owner messages still queued, so the worker message went first. Steer messages now defer without a time limit; explicit interrupts still replace the turn, and the owner can stop a stuck turn. The delivery test that asserted the fallback now asserts an hour-long turn is never replaced and the message goes at the boundary. README overview and onboarding are unchanged. Needs a Host daemon update.

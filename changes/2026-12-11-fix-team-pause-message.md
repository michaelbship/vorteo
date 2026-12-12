### Fixes

- When a worker team paused at a usage limit, the "Team paused" message was saved and broadcast from copies of its threads, so the threads themselves never held it and their next save (a label resend, for example) erased it from storage and every window. The pause now applies to the threads themselves, so a paused idle thread keeps the message when it is saved again.

## Maintenance review

Scope: the daemon's team pause on a usage limit, which keeps its saves and broadcasts; wire formats are unchanged. The feature inventory, README overview and onboarding are unchanged.

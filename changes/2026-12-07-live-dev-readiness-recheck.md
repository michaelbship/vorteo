### Fixes

- A live dev server that is slow to answer, such as on a busy Host, turns ready on its own once it answers, instead of staying failed on System Health until someone restarts it.

- Those checks stop thirty minutes after the deadline, and they no longer delay the coordinator's shutdown.

## Maintenance review

Updated the Live dev mode entry and the live dev guide: after the three-minute readiness deadline the coordinator keeps checking a server that still runs. Coordinator only; no protocol change. Needs a coordinator update to take effect. README overview and onboarding are unchanged.

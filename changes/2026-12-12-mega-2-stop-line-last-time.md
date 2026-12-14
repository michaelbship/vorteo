### Fixes

- A folded run of usage-limit stops redraws its line when its last stop's time changes, so the line's end time stays current.

## Maintenance review

Group fix for a cache review nit in 129: the line row's memo key now includes the run's last time. Covered by extending the existing redraw case. README overview and onboarding are unchanged.

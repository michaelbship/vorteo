### Fixes

- A page of agents painted while the directory was still loading could be up to 30 seconds old, so it could show a finished turn as running again, or a running turn as finished, until the load completed. A painted page now leaves the turn of an agent already on screen alone, and the completed load settles it as before.

## Maintenance review

Scope: page painting in the app's agent directory store only; the completed load, live updates and timeline streams handle turns as before. The feature inventory, README overview and onboarding are unchanged.

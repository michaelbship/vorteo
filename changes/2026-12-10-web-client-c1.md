### Fixes

- The web client's sidebar re-scanned every agent and re-parsed its labels for each parent in each workspace row on every session-store update. Sub-agent lookups now read a parent-to-children index built once per agent list, so the sidebar's active sub-agent count costs a few map lookups and the main thread and garbage collector do far less work while agents stream.

## Maintenance review

Client-only selector optimisation in the sub-agent module with one added case in its existing test suite; counts and rows are unchanged, and the feature inventory, README overview and onboarding are unchanged.

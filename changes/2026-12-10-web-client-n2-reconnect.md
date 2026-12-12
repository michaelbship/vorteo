### Fixes

- A message queue released while the host connection was down, then watched again just after a fast reconnect, could stay unsubscribed, leaving the composer queue and the sidebar count stale. A released queue now keeps its subscription only when the current connection has confirmed it.

## Maintenance review

Client-only correction to the shared queue subscription grace period, found in review before delivery, with one added case in its test file; the feature inventory, README overview and onboarding are unchanged.

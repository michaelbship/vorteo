### Fixes

- Choosing Open thread for a pending approval now goes to the end of the conversation even when the approval has no saved timeline position. Questions still use their recorded position.

## Maintenance review

The daemon now records a missing timeline position even if a provider supplied the request time. It preserves that time. The app handles older approvals without a position. This change does not move approval controls in split view. The customizations inventory, README overview and onboarding need no changes.

### Features

- Added the daemon's account-order selection rule. It uses the limiting quota window for the current model, waits for a natural reset within 15 minutes when all limiting windows will recover, and selects the first eligible account with room. The selector requires fresh, measured subscription capacity and an exact model match for automatic destinations.

## Maintenance review

The account order inventory records the selection rule and its route requirements. The selector prepares turn admission integration.

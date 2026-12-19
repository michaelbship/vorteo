### Interface

- The Vorteo update item in the sidebar, below Open questions, uses full bordered buttons for Install after work, Install now and Details, 44 points tall on touch screens and 32 on desktop, instead of small text links.

## Maintenance review

Scope: a `bordered` option on `UpgradeDecisionButtons` and the acknowledge button in `installation-upgrade-card.tsx`, used by the compact update item in `open-questions/installation-update.tsx`, whose Details button becomes an outline button. The item stays where he placed it. No Later button is added. Decisions, confirmations and accessible names are unchanged. The inventory is unchanged.

### Improvements

- Settings › Accounts groups "When a thread runs out of usage" in one place: the "Move threads in this order" switch for all providers, continuing on the profile's next model, and whether a move may use pay-per-use gateways. Each daemon that supports the choices shows its own.
- The usage panel's order line opens the Accounts settings.

## Maintenance review

App only. `AccountOrderMovesCard` in `account-order-settings.tsx`, placed in the existing Providers section after the primary connection row; the switch leaves the Claude family's order section. The next-model and gateway choices are read per daemon through `usageRollover`, and each control writes only its own field (COMPAT(usageRollover)) and hidden when a daemon does not report it. Settings search entries and strings in all nine languages. Inventory: "One account order" updated. README unchanged.

The browser walkthrough checks that turning off the next model sends only that field. A failed save says so in its own words, in every language.

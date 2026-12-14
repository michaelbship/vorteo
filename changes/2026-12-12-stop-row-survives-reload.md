### Fixes

- Turn errors stay in their own rows after a thread reloads or reconnects, even when an assistant reply follows.

## Maintenance review

Added “Separate stop messages in history” to the customizations inventory. New error rows receive distinct message IDs. Timeline projection and the app stream preserve the boundaries before and after legacy error rows. An intervening user message stays in order. The fallback treats the marker as a row boundary for legacy messages without IDs. Identified provider replies can quote it across chunks. The existing optional message ID field supports older clients. README overview and onboarding are unchanged.

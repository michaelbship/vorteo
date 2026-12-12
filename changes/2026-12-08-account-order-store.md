### Features

- Added storage for the owner's account order: an ordered list of accounts, each row's choice for its limit resets (Ask me or Keep), and what happens after the last row. A thread is meant to move only to rows of its own provider; no arrival profile for another provider is stored. The order lives in its own file beside the daemon config, is read and changed through `usage.account_order.get` and `.set` behind the `accountOrder` feature, and only the owner's app can change it. Clearing keeps the revision so a stale client cannot overwrite a later order. Nothing moves threads along it yet.

## Maintenance review

Added the "Account order" entry under Accounts and reusable workflows and an Account order section to the protocol compatibility guide (own file so older daemons still start and still place workers; `use` for resets refused until a daemon can spend them). README unchanged: nothing user-visible yet.

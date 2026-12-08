### Tests

- The workspace hover card's browser test now stubs the service translation keys the code actually uses (`sidebar.workspace.status.*`).

## Maintenance review

Test-only change following the service label fix: the hover card test still mapped the old `workspace.status.*` keys, so its running-service case failed once the code used the real keys. No shipped behaviour changes. Inventory and README are unchanged.

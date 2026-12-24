### Fixes

- Workers started at the same moment are now divided across accounts the same way as workers started one after another. Before, launches that began together could all land on one account.

## Maintenance review

`spreadWorkerLaunch` now reserves a place on the first-ranked usable account in the same synchronous step that ranks the accounts, instead of counting only after the router returned. `record` moves the reservation when the router chose another account, using the reading time captured at ranking so the count is not reset. `WorkerSpreadLedger.release` gives a place back; `createAgentCommand` calls it when a launch is refused or fails before its thread is registered, and a lead launch preview always releases. Ranking, scope and every skip, hold and boundary are unchanged. The count is in the Host daemon's memory only. No wire change. README is unchanged.

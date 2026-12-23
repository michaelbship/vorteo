### Fixes

- New Thread works again on a Host with a linked execution node. When the thread also needed a new workspace, the Host lost track of which connection had asked and refused every profile with "Only a direct, password-authenticated owner app session can attach execution nodes to a thread."

## Maintenance review

`handleWorkspaceCreation` in `packages/server/src/server/session.ts` now passes the requesting socket to `createSessionAgent`, as the other create paths already did, so the owner check on execution nodes judges the real caller. Callers other than the owner's app are still refused. No protocol, interface, inventory or README change. The session suite's helper-thread node case also stubs the signed-out account check it now reaches; that test already failed on `main`.

### Fixes

- The owner route that tests a model gateway (`/api/installation/owner/gateway/test`) is now classified in the agent front-door table as an owner-only credentials operation (`account-credentials`): agents never handle a gateway key. It was already reachable only with owner authentication (the owner route guard refuses agent request keys); only its classification was missing, which made `front-door.test.ts` fail since the gateway build.

## Maintenance review

`execution-installation/front-door.ts` and its test's pinned exclusion list only; no behaviour or stored data changes.

### Fixes

- An app without model gateway support can again save edits to ordinary accounts after a gateway has been added. The gateway it cannot see stays in place.
- Opening an older app build no longer erases saved new-thread preferences.
- A Dev environment whose daemon predates gateway accounts is shown as "update required" for a gateway and left unbound, instead of holding back every shared setting for that environment. Once Dev is updated, or reconnects, the coordinator binds it to saved gateways without another save.
- The "New threads open on" hint now describes the "Last used overall" default.

### Known limitations

- `gateway-daemon-rollback`: remove gateway accounts before rolling a daemon back to a release without them; an older daemon drops the gateway mark.
- `gateway-hidden-models-after-downgrade`: after an older daemon strips the mark, the restored mark has no hidden models and no plain-http approval until the account is created or edited again.
- `gateway-binding-refusal-visibility`: when the coordinator cannot bind a gateway in a newly updated environment, the refusal is cleared from view by the same pass and written again every pass, without its reason.
- `gateway-dev-unsupported-recheck`: an environment without gateway support is asked again every pass while a gateway is unbound there.

### Test notes

- `persisted-config.test.ts` "refuses a competing exported writer in a separate process" fails on this Mac under Node 22 because the child prints the DEP0205 `module.register()` deprecation warning on stderr. It fails the same way on the base commit, so it is environmental.

## Maintenance review

From the independent review of the gateway Mac candidate (S2, S3, S4, M3, M4).

- S2: the owner settings update merges the stored gateway definitions into a catalog sent without `X-Vorteo-Gateway-Accounts`, keeping their positions; a crafted gateway entry from such a client is refused with reason `provider`. The contract required a legacy edit to keep hidden definitions; the earlier refusal reported a conflict the client could never resolve.
- S3: the new-thread setting and last subscription account moved to their own storage key with migration; see the new-thread change note.
- S4: the app binds a gateway only to environments whose daemon advertises gateway creation, `installationGatewayAccounts` and key delivery; a later save binds an updated Dev. The coordinator also skips account preparation for a gateway binding on a daemon without `installationGatewayAccounts`, as projection already drops the definition there, so a binding made before a downgrade cannot block that environment.
- M3: an older daemon loads `config.json` through a schema without the `gateway` mark and writes the stripped entry back on its next save (checked against `c6610b75c`). The updated daemon restores the mark on load for an entry shaped as only gateway creation writes it; see execution-installation.
- Recheck C1: the restored mark has no plain HTTP approval, so the coordinator's creation replay for a plain HTTP gateway was refused as "already in use", which blocked the Host's shared settings and key delivery. The replay now restores the approval when the saved address is plain HTTP on another machine, which a binding could only have been created with; every other identity field must still match. Plain HTTP to this machine needs no approval, so a replay that differs only in approval there is still refused.
- Recheck C3: older apps (`c6610b75c` and the live `6ec897ce7`) do not drop exclusion IDs they cannot resolve. Every exclusion editor (`resource-exclusions.tsx`, `provider-detail-page.tsx`, `shared-catalog.tsx`, `shared-plugins-page.tsx`) copies the whole exclusion object and adds or removes only its own ID, so an older app cannot lift a gateway's exclusion. No server change.
- Recheck C4: the coordinator binds saved gateways to an environment that has none once its daemon advertises `installationSettingsAuthority`, `installationGatewayAccounts`, `gatewayAccountCreation` and `gatewayKeyDelivery` (journal reason `gateway-account-binding`). It asks only environments that are missing a binding.
- M4: `createProviderAccountBinding` already compares and writes without yielding, and `applyPatch` commits synchronously, so no other config write can interleave. A concurrency test now covers two competing creations.

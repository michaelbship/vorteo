### Fixes

- A model gateway whose key was lost in a restore now shows the key as missing, and the coordinator delivers it again on its own. Saving the same key again also delivers it again.
- The coordinator no longer connects to the Host every five seconds for each gateway to check its key. It reads the Host's provider list once per daemon connection, so after a start, restart, reconnect or restore.
- A malformed gateway definition no longer stops ordinary provider-key sync for other accounts.
- Right after a Host restart, a gateway still loading is checked again until it settles, and a refused re-delivery is retried with backoff until the Host accepts it.
- A Host key folder with the wrong owner or permissions is reported as `gateway_key_store_unusable`, not as a missing key.
- A gateway binding the coordinator cannot add for a newly updated environment leaves that environment unbound and reported; the other environments still receive their settings.

### Known limitations

- `gateway-missing-key-status`: a gateway whose key is missing shows status "error" with `gateway_key_missing`, not "unavailable".
- `gateway-receipt-check-order`: the coordinator records a re-delivered key as handled before the gateway authority checks that the receipt matches the delivery.
- `gateway-key-loss-without-reconnect`: a key file lost while the Host stays connected is noticed only after the Host reconnects or the owner saves the key again.
- `gateway-key-store-unusable-display`: Settings shows `gateway_key_store_unusable` as "unreachable"; only the entry's own text names the key folder problem.

### Test notes

- The restore demo (`gateway-key-restore-demo.posix.test.ts`) uses the real Host snapshot manager, key store, receiver and coordinator check, but stands in for the daemon WebSocket with an object that serves that snapshot.

## Maintenance review

From the independent review of the Mac candidate (B1, S1, M1). An unavailable provider client can now say why, through the optional `unavailableReason`, and the provider snapshot publishes that as the entry's error. A gateway account without its key for its address reports `gateway_key_missing` this way, without a network call or a Claude Code process; `isAvailable` still answers false, so threads still refuse to start. The coordinator's check reads `gateway_key_missing` from the Host snapshot through its shared daemon connection, once for each new connection, and answers each reported account once. The ordinary key authority recognises gateway definitions by their tag alone and never parses their address; the gateway authority keeps the strict check. The recheck found that a Host answers its provider list before loading finishes, so the check now keeps an answer only for entries that have settled, re-reads on a backoff (5 seconds doubling to 5 minutes) while any is still loading or absent, and treats an account as handled only after the Host accepts its key, retrying a refused delivery on the same backoff. The binding step for environments that gain gateway support validates each environment separately and records `account_binding_unavailable` for one it cannot bind. The owner gateway Test route keeps its behaviour with a synchronous handler. README overview and onboarding are unchanged.

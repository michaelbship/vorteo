### Fixes

- Settings keeps saved model gateways and **Remove** while the Host is offline and the coordinator is reachable; adding or updating a gateway waits for the Host, which runs the Test. The confirmation says the key leaves each environment when Vorteo next reaches it.
- Saving a gateway's key again reopens a cached rejection of that key on every environment the key reaches, Dev included, so a gateway fixed on its side works again without a daemon restart. A rejected key is sent again at most once per delivery.
- The owner's Test reopens only the gateway it tested: the same key, at the same address, under the same plain-http consent.
- Adding a gateway no longer fails its key step when the coordinator binds another environment in between: the key is sent once more at the current revision.
- A gateway definitions file that broke while the coordinator ran, followed by a save that never reached `state.json`, now pauses gateways at the next start, keys kept, instead of loading none.
- The Host's key cleanup reads the installation policy inside the key store's lock, so a key saved while a cleanup waited is judged by the newer policy.

## Maintenance review

Fixes from the second ordinary, security and cache reviews of the gateway port. The unused `GatewaySource.forget` is removed. Tests, each failing before its fix: the section's actions with a capable coordinator and an offline Host (`managed-gateway-adapter.test.ts`), the add-time key retry (same file), two gateways sharing a key (`gateway-source.test.ts`), the same key delivered again to Host and Dev (`gateway-key-delivery.posix.test.ts`), a save between the cleanup's policy read and its prune (`host-key-store.posix.test.ts`), and the double fault (`runtime.gateway.test.ts`). The providers guide, the installation guide and the customizations inventory describe the changes; the README is unchanged.

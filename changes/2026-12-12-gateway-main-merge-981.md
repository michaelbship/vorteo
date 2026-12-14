### Maintenance

- Merge main (#981) into the model gateway work; both sides kept.

## Maintenance review

One conflict, in `provider-snapshot-manager.ts`: a provider's failure entry keeps both the gateway's `providerFailureDetail` (an `errorCode` such as `gateway_key_rejected`) and #981's Host grant fields (`hostCredentialUnavailable`, `hostGrantExpiresAt`). #981's Claude Host credential readiness covers managed Claude sign-ins delivered by the coordinator; gateway keys use the host key store and their own missing-key code, so neither duplicates the other. The README and inventory are unchanged.

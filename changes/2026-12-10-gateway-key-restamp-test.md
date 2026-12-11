### Test notes

- `accounts/provider-secrets-runtime.test.ts`, "a settings revision change with the gateways unchanged re-stamps their records and re-delivers each key once", pins what the gateway key authority already does (`reconcileGatewayRecord`). Until now only a scratch test outside the repository showed it. With two gateways, it checks:
  - On any settings revision change with the gateway definitions and keys unchanged, each record follows the new policy revision. The key revision is unchanged, there is no fence, and the stored key's hash is unchanged.
  - Each gateway's own key is re-delivered exactly once to each environment, to its own binding, with no withdrawal and no empty delivery.
  - A second reconcile at the same revision does nothing.
  - While the Host is away, its re-delivery stays pending and is retried, never dropped and never turned into a withdrawal. It lands with the same key once the Host is back.
- The test harness gains `refuseDelivery`, mirroring `refuseWithdrawal`, to keep an environment's daemon away.

## Maintenance review

Test only; no product code changes. It documents, for the reviewer and for the release gate harness, behaviour that the release installed on Rapid already has. README overview and onboarding are unchanged.

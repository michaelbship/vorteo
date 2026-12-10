### Features

- "New threads open on" now covers profiles too. "Last used overall" starts a new thread on the profile of the most recent thread, on any account. "Last used subscription" starts it on the profile of the most recent thread that launched on a subscription account; a thread on a model gateway doesn't change it. Switching the setting needs nothing re-recorded, because both are remembered.

- A brand-new device's first thread no longer starts on a model gateway nobody chose: the first subscription account in the order wins, and a gateway is used only when it is the only account that can launch, so a gateway-only install can still send at once. A gateway used on purpose can still be remembered under "Last used overall".

### Known limitations

- gateway-pay-per-use-detection (existing): a launch counts as pay-per-use only for gateway-account-\* accounts, the same rule the provider half of the setting uses. This closes last-used-subscription-half from the earlier change.

### Test notes

- Unit tests cover a gateway thread changing only the overall half, switching the setting back and forth, a gateway ordered first (the subscription after it wins), a gateway-only install (the gateway is used and Send is ready), a gateway whose following subscription cannot launch, and nothing connected. A wiring test drives the composer's start function with account-order status readings through to Send readiness.

## Maintenance review

The remembered profile gains a `subscription` field under the same separate key; older readers ignore it. Both new-thread launch paths pass the launch's account so the right half is updated, and the composer reads the half the setting picks.

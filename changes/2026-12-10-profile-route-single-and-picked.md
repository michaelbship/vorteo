### Features

- Single-model profiles now start where the owner's account order says, like multi-model ones: the first account in the order that can run the profile's model now. When none can, the launch holds with the same readable reason; a single-model profile has no other model to try.
- An account the owner presses in the new-thread Account step (or "Use account defaults" for it) wins over the order for that thread: the profile's models are tried, in order, on that account only, and the launch holds with a reason naming it rather than moving to another account. An account the start rule filled in still follows the order.

### Upgrade notes

- On the first launch after this update, an existing profile may start on a different account of the same provider than before: the first in the owner's order with room, instead of the account shown in the Account step. Rolling back restores the old choice for new threads, because routing stores nothing: no setting, order, profile or list changes. Threads already started keep the account they started on.

### Test notes

- The server demo covers a migrated single-model Claude profile with Home then Work in the order (Home; Home out: Work; both out: the hold message; Work picked while Home has room: Work; the picked account out: a hold naming it; no saved order: the Settings order) and that the per-launch flag never reaches the agent's config. App tests cover setting the flag on the owner's press, clearing it on any automatic fill, and the launch config carrying it only when set. The mover's wall snapshot is unchanged.

## Maintenance review

This closes single-model-profiles-unrouted and profile-launch-ignores-picked-account. The new create-config field `accountChosenByOwner` (COMPAT(accountChosenByOwner) in docs/protocol-compatibility.md) is read once, at the start of the profile routing, and removed there, so it is never stored or replayed. Older daemons drop it; older apps never send it.

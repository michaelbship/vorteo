### Fixes

- In Settings › Profiles, "Add a model" offers one choice per provider ("New Claude model", "New Codex model") and stores the provider type, so the owner's account order decides which account runs it. A model gateway appears under its own name and stores that gateway, since a gateway is only used when a profile names it. Before this, a new model stored the account it was added from, which pinned it to that account. Nothing with that shape was ever installed, so no stored profile needs converting.
- A model naming a provider type shows the catalog details of an account of that type instead of "not connected".

### Known limitations

- profile-launch-ignores-picked-account: a new thread on a multi-model profile follows the account order even when the owner deliberately picked an account for it, because a launch doesn't yet say whether the owner picked the account. To close: an accountChosenByOwner flag on the create config, read as the resolver's explicit account.

## Maintenance review

Editor-side change plus a marker in the server's launch path; the stored profile shape is unchanged (a model entry's provider was already either a type or an account id).

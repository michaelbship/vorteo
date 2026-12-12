### Fixes

- A new thread on a plugin-provided account (for example Antigravity) that has no settings entry starts again. The check for a removed account, added in the previous commit, now asks whether the daemon has a client registered for it, as the launch itself does, instead of a fixed list of built-in providers. An account with neither a settings entry nor a client is still refused by name.

### Known limitations

- None new.

### Tests

- Session tests: a plugin-provided account with no settings entry launches (it failed on the previous commit, refused as "isn't available any more"); a removed gateway, neither in settings nor registered, is still refused by name.

## Maintenance review

Launch path only. Nothing new is stored; no protocol change.

### Maintenance

- Add a host key store to the daemon: one private file per account in `vorteo-host-keys/` under its home, holding a key with the address it was saved for. A key is handed only to its own account and only for that address. Keys with control characters, links and files others can open are refused. One lock covers saves, removals and cleanup, which removes the keys of accounts no longer configured, judged by the settings at that moment, at start and after each settings change, along with key copies a failed save left behind. Installation snapshots skip the folder, and on a Mac the Host marks it for Time Machine on every save and at start. Private files are chosen over the macOS Keychain on purpose. Nothing saves keys yet.
- The store keeps one lock per key folder in the process, refuses to save a key for an account that is not configured, does not stop a cleanup at an entry it cannot remove, refuses a named pipe at a key path instead of waiting on it, and gives up on a Time Machine check after 5 seconds.
- The Time Machine exclusion helper moves out of the snapshot code so the key store can share it, and now reports whether the mark is in place.

## Maintenance review

Accounts and reusable workflows gains "Host key store", marked incomplete: the store, its checks and its cleanup exist, and no account saves a key in it yet. It names what Time Machine exclusion does not cover. Providers gains a Host key store section. No other inventory entry changes.

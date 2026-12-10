### Features

- One account order. In Settings > Accounts, Move up and Move down order the accounts inside each provider family, and the account picker and automatic moves follow that one list. "Move in order" and the end-of-order choice (Wait for a reset, or Ask me) sit beside it as shared settings. The Quotas card is now read-only. It shows where threads go now, the next account with room, why each account is skipped, and which accounts can't move, with a link to Settings.

### Known limitations

- After an older app reorders provider families, accounts inside a family tie and follow the shared definitions order. (`account-order-family-ties`)
- "Move in order" and the end-of-order choice appear only in the Claude family's card. (`account-order-moves-claude-card`)
- A daemon without the status read shows no Quotas card, and the app no longer estimates now and next itself. (`account-order-card-older-daemon`)
- Settings backups drop the "Move in order" setting so older coordinators can always read them. (`account-order-moves-backups`)

### Test notes

- The browser theme stub cannot render the app's animated Switch, so the one-list browser test stands a plain checkbox in for it. The lucide icon stubs and the zinc and red palette stubs gained the entries the Settings page uses.
- On a cold Vite dependency cache, the first browser run can reload mid-test ("optimized dependencies changed"), which fails with a module import or a null React dispatcher. A second run passes.
- On Linux, a scratch HOME with a long path makes the coordinator e2e test's Unix socket path exceed the system limit (`listen EINVAL`). Use a short HOME, such as one under /tmp.

## Maintenance review

The order for moves is each account's place in the shared definitions within its family, as Michael decided. The daemon reads it from the projected `order` values (family rank plus place over 100); no new field is added. The per-daemon `account-order.json` and its get and set requests are retired: the daemon no longer advertises `accountOrder` or builds that store. `accountOrderMoves` reaches daemons like `timeZone`, but neither side stores it where an older release reads strictly. The daemon keeps it in `account-order-moves.json` beside config.json, never inside it. The coordinator's settings journal splits it out of `state.json` and its backups into `shared-settings/account-order-moves.json`, and merges it back on read. A rollback check wrote both sides with this code and loaded them with the installed release's own config loader and settings journal: both read the files, and both refused the same files with the key inline. The Mac's one-list Settings and Quotas work was recovered from its working copy. The editable Quotas card, its draft model and their tests were retired; copies are kept in the work folder's archive. Host demo: after the owner moves Spare above Studio, the status read and the next move follow it. With the Settings order ignored, the demo fails. Unit tests cover the order reader, the daemon's own file, the journal split and the app's order model. The browser walkthrough has four captures.

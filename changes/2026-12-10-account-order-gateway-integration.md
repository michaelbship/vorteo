### Maintenance

- Brought the account order and the model gateway together: both keep their data out of the shared settings file older coordinators read, and a gateway account is only ever an explicit "Ask me" choice.

### Known limitations

- A gateway account has no place in the Settings account order (the gateway branch lists gateways outside the provider families); the move rule sorts it by its own order and only offers it as an explicit "Ask me" choice. (`account-order-gateway-outside-order`)

## Maintenance review

Merge of feat/gateway-rapid (d12353558) into the reviewed account-order branch (6f8dfaa5a). Lists both features add to (messages, permissions, settings headers, admission query, capability flags, inventory, tests) keep both entries. The settings journal now splits accountOrderMoves out first and the gateway definitions second, so the gateway entry stays keyed to the exact state.json text, which holds neither; on read it merges gateways back first, then the setting. A gateway account is never a direct sign-in: the move rule checks its gateway mark, so even a gateway entry with a full sign-in environment and a reading with room never receives an automatic move. New tests cover an older coordinator's start with both a gateway and the setting saved, the one list with a gateway present, and "Ask me" offering a gateway with its cost wording.

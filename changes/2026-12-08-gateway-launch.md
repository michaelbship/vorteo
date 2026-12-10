### Maintenance

- A provider entry that extends `claude` and carries the new optional `gateway` mark launches Claude Code with its gateway's address and its own key from the host key store, with every other vendor credential blanked and no environment taken from the built-in entry. It needs a Claude folder of its own, never takes a setup token, refuses to start without its key or after its address changed, has no Claude sign-in, and always runs in the daemon process. A client's settings write cannot add the mark or move a gateway's address or folder. The address and the blanks are also pinned in the inline flag settings, every inherited credential-like variable is blanked, non-essential traffic is off, the account's Claude folder must be its own under the daemon home, no Claude sign-in probe or discovery starts for it, and it takes no provider options from the built-in entry. Full sign-in and gateway launches share one credential list. Nothing creates such an account yet.

## Maintenance review

Accounts and reusable workflows gains "Model gateway accounts", marked incomplete because nothing creates one yet. Providers gains a Model gateway accounts section with the rollback step. No other inventory entry changes.

### Features

- Add model gateway accounts: in Settings under Providers, **Add model gateway** takes a LiteLLM-compatible gateway's address and key, tests them, and saves an account whose models a thread can use.
- Keep provider keys in a private host key store in each daemon's home, handed only to their own account and only for the address they were saved for.
- The installation coordinator keeps each gateway key in its own state and delivers it to every environment that may use it; removing the gateway withdraws the key.

### Fixes

- Keep gateway definitions, and every setting that names a gateway, out of the shared settings file, so a coordinator rolled back to an older release still starts; entries an older release dropped or edited come back on update.
- If the gateway definitions file cannot be read at start, move it aside once, keep every gateway key on the Host, and pause gateways until the owner restores the file and restarts the coordinator; the log names which case happened and the moved file.

## Maintenance review

Ports the installed gateway work onto current main as one reviewable change: the host key store, the gateway client, model list and test route, the daemon's gateway launch with every other vendor credential blanked, the coordinator's gateway definitions file with its rollback handling, and managed key delivery. Test fixtures use invented accounts and addresses. Wire changes are optional fields, opt-in headers and a request and response pair gated on an advertised capability; `docs/protocol-compatibility.md` records them. The providers guide, the installation guide's rollback and known limitations, and the customizations inventory describe the behavior. The README overview is unchanged; the Settings entry point is described in the providers guide.

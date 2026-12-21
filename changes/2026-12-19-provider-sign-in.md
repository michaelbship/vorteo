### Security

- Provider sign-in runs only from the owner's app connected to the Host with its password. Agents, MCP tools, the local CLI, service and plugin sessions, routed or host-link sockets and passwordless daemons are refused with a message to run the provider's sign-in command on the Host. A standalone desktop app on its own daemon signs in with that command too.

### Improvements

- Grok signs in from the app on a Host with a password: its card shows the sign-in link and one-time code with a live status and Cancel, and turns on once the code is approved. The Host runs `grok login --device-auth` with fixed arguments, no shell, and time and output limits.
- Add provider lists installed providers first; Add opens sign-in inside the card, Remove cancels unfinished setup, and saved connections keep their switch while signed out.
- Settings › Accounts finds newly bundled providers such as Grok even when external plugins are off, and Grok's card opens its X search settings.

### Fixes

- System health no longer flags an unconnected, signed-out CLI as broken.

## Maintenance review

Server, protocol, client, plugin SDK and app. The gate is `Session.canMutateExecutionNodes` (the existing owner fence); `canRunHostDeviceLogin` adds the Host binding for a plugin CLI's own login, which belongs to the socket that started it and ends with its connection, on Cancel, expiry and shutdown. Protocol additions are optional and gated (COMPAT(providerLoginOwnerApp), COMPAT(pluginDeviceLogin), COMPAT(pluginBuiltinProviders)), documented in `docs/protocol-compatibility.md`. Adapted to upstream: plugin settings rows are computed in the Accounts page (`usePluginSettingsEntries`) rather than through the Settings screen, so finding them through Settings search waits for the Settings restructure. Refusal cases follow the case table (A-cases S1 to S8, S11): refused caller types, routed, host-link, passwordless, no socket, service and plugin sockets. Inventory: "Provider sign-in only from the owner's app", "Built-in provider discovery", "Grok Build and X search" and "Provider management and diagnostics". README unchanged. Tests use the existing Providers settings section. Owner decision needed upstream: refusing a standalone desktop app's local credential changes desktop setups.

A provider card reads its plugin settings screens from `PluginSettingsEntriesContext` when an enclosing screen supplies them, and otherwise from the loaded plugins; the paid-usage browser walkthrough supplies them through that context and its toasts through the real toast provider with a fake, instead of mocking either module.

The providers section test supplies plugin settings screens through the same context instead of mocking the module; a card mounts the live plugin lookup only when no screen supplies the list. Test comments name the behaviour they cover. COMPAT tags carry the date this change adds them. No definite-assignment or non-null assertions. Test fixtures use neutral account names.

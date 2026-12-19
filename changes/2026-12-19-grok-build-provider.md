### Improvements

- Grok Build runs as a bundled provider, with credit usage tracked across Grok homes. It replaces the separate Grok usage plugin.
- While the Grok CLI that search runs is signed in (in the Grok home set for search, or the Host's default), other interactive agents can search X through it, with batched queries and a five-minute cache. Threads on a Host without a signed-in Grok do not get the tool. Settings choose the model, reasoning effort, web search default and timeout.

### Fixes

- An installed but signed-out Grok shows in Settings › Accounts as installed and off, instead of missing.

## Maintenance review

New `plugins/grok-provider/` (provider, tool-call display, X search, usage moved from `grok-usage-source`, settings screen); the built-in plugin list names it instead of the usage plugin. The plugin SDK's provider status accepts an optional `reason: "sign_in_required"`, which the daemon reports as a signed-out detection; older plugins omit it. The generic ACP catalog keeps Grok's icon but no longer offers it as a second provider. A search ends within a short grace after the CLI exits, times out or is cancelled, even when a helper the CLI started keeps its pipes open. In-app sign-in comes in the next change. Inventory: "Grok Build and X search" added. README unchanged.

Search waits for the CLI in one place: it settles on close, on error, 250 ms after exit or 1 s after a stop, and then closes the pipes a helper may still hold.

The search cache reads an injected clock. Test comments name the behaviour they cover. Usage forgets a remembered Grok home once it is signed out or its home is gone, and every remembered home and key once Grok is switched off; a later launch remembers it again.

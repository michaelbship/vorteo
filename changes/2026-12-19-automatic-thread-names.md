### Features

- A new thread names itself from its first message, and Rename offers three suggestions.
- Rename shows which account and model wrote a suggestion and links to Metadata generation, which now shows open in Agents.
- Claude title suggestions use a short prompt with no tools, MCP servers or settings sources when the provider can launch that way.

### Fixes

- Reopening Rename keeps regenerated suggestions, and naming recovers its capacity once a provider session finishes closing.
- A short first message counts and clips whole characters, so an emoji is never cut in half.

## Maintenance review

The workspace title suggestion service now names threads too. A workspace is still named only by its own creation path, as before; a thread never names it. Thread suggestions are gated on the optional `agentTitleSuggestions` capability; older hosts keep the plain rename dialog. The new `agent.title.suggest` request and its optional writer field are additive; their compatibility notes carry the date this lands. Structured generation takes an optional abort signal. The Rename dialog test stubs the router and provider list, with the reason beside them, and checks that the Metadata generation link opens the Agents section. The inventory gains the automatic naming and lean metadata entries; the metadata generation guide explains the account rules. README overview and onboarding are unchanged.

The stacked session reuses the provider type import already in use by account switching.

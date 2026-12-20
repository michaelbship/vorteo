### Features

- Make `browser_new_tab` and `browser_list_tabs` addressable with an optional `target` (`headless`, `desktop`, an exact `hostId`, or `auto`), and report connected browser hosts and each tab's owning host visibly in tool output and structured content.

### Fixes

- Prefer the headless browser host over a reconnecting desktop app when `browser_new_tab` does not pass an explicit `target`, preventing desktop reconnects from silently taking over background tabs. Browser tools remain off by default until explicitly enabled.

## Maintenance review

Addressable browser tools: scope covers `packages/server/src/server/browser-tools/{broker,tools,broker.test,tools.test}.ts`, `public-docs/browser-tools.md` and `docs/vorteo-customizations.md`. Wire compatibility is preserved: `target` is resolved inside the server broker (`BrowserToolsExecuteInput`) without changing the strict wire command schemas sent to existing desktop or headless browser hosts, and `listHosts`/`getHostForBrowserId` are optional on the tool registration interface. Verified with focused Vitest suites (`broker.test.ts`, `tools.test.ts`: 67 tests passed, covering default off policy, headless-before-desktop priority on desktop reconnect, explicit `desktop`/`headless`/`hostId` routing, unknown target error listing connected hosts, and visible host attribution in `browser_new_tab` and `browser_list_tabs`). Not yet deployed or verified against a live desktop app and headless host simultaneously.

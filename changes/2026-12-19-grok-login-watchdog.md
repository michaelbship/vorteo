### Security

- A Grok sign-in no longer outlives the plugin that started it. If the plugin exits abruptly after showing the code, the waiting `grok login` stops too, so approving that code later cannot sign the Host in after the app was told the sign-in failed.

## Maintenance review

Grok plugin only. On macOS and Linux `grok login --device-auth` runs under a small Node watchdog (`GROK_LOGIN_WATCHDOG`, run with the plugin's own Node) that leads its own process group, relays the CLI's output and exit code, and kills its group when the pipe from the plugin closes. Cancel, expiry and shutdown still kill the group as before. Windows keeps the direct spawn; its plugin-crash case is not verified. A test with a fake CLI covers it. Found in a second-vendor review (finding M5). Inventory: "Grok Build and X search" limit updated. README unchanged.

### Fixed

- Update `packages/app/src/execution-installation/client.test.ts` to include the optional `holdStopsAt=1` query flag introduced with installation hold wind-down.
- Wrap non-open transport send errors (such as `WebSocket not open (readyState=2)` while a restarting daemon closes its socket) in `DaemonConnectionError` inside `DaemonClient` so callers retrying on connection errors handle restart transitions cleanly.

## Maintenance review

- Scope is limited to `packages/app/src/execution-installation/client.test.ts` and `packages/client/src/{daemon-client-websocket-transport.ts,daemon-client-transport.ts,daemon-client.ts,daemon-client.test.ts}`.
- `createWebSocketTransportFactory` preserves its exact error message via `TransportNotOpenError` (subclass of `Error`); `DaemonClient` wraps non-open/closed transport send failures in `DaemonConnectionError` with `outcome: undefined` and the underlying error as `cause`, leaving non-connection send rejections untouched.
- Verified locally with focused app (`packages/app/src/execution-installation/client.test.ts`) and client (`packages/client/src/daemon-client-transport.test.ts`, `packages/client/src/daemon-client.test.ts`) Vitest suites, `npm run lint`, and full workspace `npm run typecheck`.

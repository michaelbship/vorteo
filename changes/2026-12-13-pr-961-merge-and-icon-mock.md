### Tests

- Merge `main` into the build queue branch (preserving both `BackgroundWorkCard` and `BuildQueueCard`), add the `ChartGantt` icon mock in `attachment-summary.test.tsx`, and return a `DaemonPermission[]` array (`[]`) from `getPermissions()` in `websocket-server.notifications.test.ts`'s session fixture so the `daemon.read` gate evaluates cleanly.

## Maintenance review

Merges current `main` and fixes the `lucide-react-native` icon stub in `attachment-summary.test.tsx` and the session `getPermissions()` fixture type in `websocket-server.notifications.test.ts` while preserving the `daemon.read` permission gate and introducing no production behavior or documentation changes.

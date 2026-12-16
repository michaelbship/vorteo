### Fixes

- `vorteo-node service` writes the service label from `VORTEO_NODE_SERVICE_LABEL` into the unit it generates, and tells the daemon its own label. Before, it always wrote the default label, so loading the generated unit would have replaced the default Node service.
- The update helper is started with the daemon's home directory, so it finds the service's unit where the daemon does when a service sets its own `HOME`.
- `vorteo-node update check` and `update apply` say which of the manifest URL and the public key is missing. A release build carries its key, and was still told both were required.
- Menu bar: the Power card's caption fits its card, and the Keep awake caption is two lines.

## Maintenance review

- Scope covers `tools/vorteo-node/internal/sys/darwin.go` (the unit template, and one environment entry in the update helper's launch plist), `tools/vorteo-node/internal/cli/cli.go` (two error messages), one test, and two caption functions in the menu bar app. No wire or Host change.
- The first two were found by the companion-update proof, which ran a second Node service under its own label and home. With no custom label and the account's own home, the generated unit and the helper's plist are what they were, except that the helper's plist now names `HOME` explicitly with the value launchd would have given it.
- The helper change is inside the reviewed update flow. It adds one environment variable to the plist and changes no decision, ordering or lock.
- The installer still registers the default label only; a service under another label is registered by hand from the generated unit.
- Verified: `go vet` for darwin and linux, `go test -race` on `internal/sys`, `internal/cli` and `internal/daemon`, a new case for the generated unit, and a Swift typecheck. Not verified: the helper's `HOME` entry on a real update, and the captions in the running app.

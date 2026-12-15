### Features

- Add a native macOS SwiftUI menu bar companion app (`tools/vorteo-node/macos/VorteoWorkerMenuBar`, built into `Vorteo Worker.app` with system `swiftc`) showing live active and queued jobs, Worker memory usage, system load, power status, one-click queue pause/resume, battery pause toggle, and LaunchAgent auto-start preferences.
- Add a local-only `0600` Unix domain control socket (`<stateDir>/control.sock`) in `vorteo-worker` serving `/local/status`, `/local/pause`, and `/local/preferences` with audit logging and zero network exposure.
- Add macOS (`pmset`) and Linux (`/sys/class/power_supply`) power-source detection plus persisted `pauseOnBattery` policy in `config.json` that holds queued jobs while on battery power and dispatches automatically when AC power returns.

## Maintenance review

- Scope covers `tools/vorteo-node/internal/{sys,identity,sched,daemon}` and `tools/vorteo-node/macos/VorteoWorkerMenuBar`.
- Verified: `go vet ./...` on darwin and linux, `go test -count=1 -race ./...` (12/12 packages including `TestLocalControlSocketPauseAndBatteryPolicy` and `TestParseDarwinPMSetBatt`), `npm run lint` (0 warnings, 0 errors), native `swiftc` build of `Vorteo Worker.app`, and live verification against `control.sock` on macOS.

### Improvements

- Nodes: added RAM, CPU and disk percentage caps for jobs, set with sliders under Preferences in the Mac menu bar monitor and Linux tray or with `--max-memory-percent`, `--max-cpu-percent` and `--max-disk-percent`. Each slider shows what the percentage means on that machine and what jobs use now.
- Nodes: jobs can carry a short title. The monitors show each job as three rows, title first, and the Host's `node_exec` tool asks agents to name every job in under five words.

## Maintenance review

Node percentage caps and job titles. `tools/vorteo-node` gains `maxMemoryPercent`, `maxCpuPercent` and `maxDiskPercent` in its config, local preferences and status, enforced in the scheduler and storage guard, plus an optional `title` on `POST /v1/exec/start`. The Mac menu bar monitor and Linux tray add the sliders and a three-row job layout. `node_exec` gains an optional `title`, and Node telemetry gains optional cap fields (`diskTotalBytes`, `maxMemoryPercent`, `maxCpuPercent`, `maxDiskPercent`). Go race suite (`go test -race ./...`) and server node tests pass. README unchanged.

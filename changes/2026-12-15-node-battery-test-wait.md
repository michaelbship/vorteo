### Fixes

- Fix a Node test that could fail a release build on Linux by reading a job's state before the job had finished.

## Maintenance review

- Scope is one test, `TestLocalControlSocketPauseAndBatteryPolicy` in `tools/vorteo-node/internal/daemon`. No product code changed.
- The Node release run after the companion merge failed on Linux with "expected queued job to succeed after AC restored, got running". The test read the job's state from a single `Wait`. `Wait` returns as soon as the job has new output, so for `echo` it can truthfully answer "running" in the moment between the output being written and the exit being recorded. A scratch job that prints and then sleeps shows the same answer every time: state `running` with the output in hand.
- The test now keeps waiting from the offset it has read until the job is over, with a 15 second limit, so a job that never finished would still fail it. The assertion that the job succeeds is unchanged.
- Not a scheduling defect: the job was dispatched and running, which is what releasing the battery pause is meant to do. Verified: the test 20 times under the race detector on macOS, and the unfixed test 50 times on Linux arm64 without the race detector (it passed every time there, so the failure was not reproduced locally; the diagnosis rests on `Wait`'s return rule and the scratch job).

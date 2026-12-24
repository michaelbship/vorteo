### Added

- The graph engine can now do a step with a worker thread, a check command or a question to you, and agents get tools to save a graph, start, view and stop a run, and finish a step. All of it is off unless the Host's configuration sets `daemon.graphRuns` to `true`.

### Maintenance

- A worker-limit refusal at the start of a turn now carries the `worker-limit` code. The daemon reserves two thread labels for graph runs and can tell one listener when a question is answered or withdrawn.

## Maintenance review

The Incomplete integrations entry is renamed "Graph engine, first step" and now states what is built, that it is off by default, and that no run has used a real thread on an installed daemon. Three changes apply with the setting off: the reserved labels, the refusal code and the question listener, which nothing sets unless the engine opens. No wire message, capability or app change. The graph engine guide gained sections on how a step is done and the drills still to run, and the ideas list gained four entries. README is unchanged because the feature is off and unproven.

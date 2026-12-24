# Graph engine

The graph engine runs a saved graph of steps: agents, commands, questions for you and other graphs, arranged with Choose, Repeat, Together and For each. It is the planned base for the third Factory and for Vorteo's own delivery.

**Status: source only.** The parts below are written and tested. Nothing in the daemon calls them yet, so no behavior has changed. The setting `daemon.graphRuns` exists and starts off; nothing reads it yet. Planned work is listed under [Build order](#build-order).

Ideas set aside for later live in [graph engine ideas](graph-engine-ideas.md). Add to that list whenever you defer something while building.

## What exists

All of it is under `packages/server/src/server/runs/`.

| Part               | File               | What it does                                                                                            |
| ------------------ | ------------------ | ------------------------------------------------------------------------------------------------------- |
| Saved-graph format | `graph/schema.ts`  | The versioned format of a saved graph: steps, ends and the four shapes                                  |
| Save checks        | `graph/checks.ts`  | Refuses a graph that breaks a rule, before it can be saved or run                                       |
| Saved-graph store  | `graph/store.ts`   | `$PASEO_HOME/graphs/<graphId>/v<N>.json`. Checks a graph, then saves it as the next version             |
| Record format      | `record/moves.ts`  | The start of a run and every kind of move a run can make                                                |
| Record store       | `record/store.ts`  | One directory per run under `$PASEO_HOME/runs/`, with an append-only list of moves                      |
| Engine core        | `engine/decide.ts` | Reads a graph and a record, and returns what to do next. No input or output of its own                  |
| Run driver         | `engine/driver.ts` | Writes each move, then makes it through ports for threads, commands and questions. No port is wired yet |
| Port router        | `ports/router.ts`  | Sends each step to the port for its doer, and names the steps of a graph nothing can do yet             |
| Thread labels      | `daemon/labels.ts` | The two labels that tie a thread to one start of one step                                               |
| Run service        | `service.ts`       | Puts the stores, the driver and the ports together for the daemon and the agent tools                   |

## How a run works

A run never stores where it stands. `decide(graph, moves)` walks the graph against the record and works the position out again each time. This is what makes a restart safe: after a restart the daemon reads the record, calls `decide`, and gets the same answer as before.

- **The record comes first.** The driver writes a move, waits until it is on disk, and only then acts on it. A crash between the two leaves a move with no effect, which the driver can see and repair. The other order would leave an effect with no move.
- **A ticket names one start of one step.** It holds the place in the graph, the try of the nearest Repeat and a count of every start at that place. A finish is accepted only for the ticket that is open. A late finish from an earlier try is refused, and a repeated finish gets the first answer back.
- **A place is a path of item positions**, joined with dots. Paths of a Choose, sides of a Together and entries of a For each add `p:`, `s:` and `e:` segments. Places never contain names, so renaming a step in a new graph version does not move it.
- **Starting a Repeat again makes its earlier moves stale.** Moves inside the Repeat from before the `again` move no longer count. Nothing is deleted.
- **A run uses the graph version it started with.** `run.json` records the graph id and version. A saved version is written once and never changed.

- **Named values travel with the walk, not with the run.** A step sees the values given by the steps the walk passed on the way to it. A side never sees a value its neighbour gave, and a new try of a Repeat never sees a value from the try before. A For each over a list nobody gave runs no entry, and the record says so.
- **An answer the question did not offer changes nothing.** The run goes on waiting. The driver refuses such an answer before it reaches the record.

`decide` returns actions: start a step, stop a step, ask you, or write a move. It never starts a thread or runs a command.

## The driver and its ports

`createRunDriver` carries out what `decide` returns. It writes each move, waits for it to reach the disk, then calls a port: start a step, stop a step, ask you, look at a step after a restart, or close what an ended run left open. No port is implemented yet, so the driver runs only under test.

- **Every port must be safe to call twice with the same ticket.** After a restart, `recover` makes again every effect whose move is in the record. A start that was written but never made is started again under the same ticket. The port looks for a thread, question or inner run that carries the ticket before it makes a new one.
- **A step that cannot start is trouble.** The driver writes "failed" for it, so the graph or you decide what happens next.
- **A command that changes something outside the worktree is never cut off half way.** The stop port receives the step, lets such a command end and drops its result.
- **One reader-then-writer per run at a time.** Two finishes that arrive together cannot both decide from the same record.
- **A call returns once its own move is on disk.** Starting, finishing, answering and stopping do not wait for what follows. The thread that finishes a step still holds its place under the worker limit until its call returns, so waiting inside the call for the next step to start could wait for ever. `settled` waits for what follows, and a failure there goes to `onError`.

## The run service

`createRunService` is the one thing the daemon and the agent tools talk to. It opens both stores, builds the driver, and hands the ports a way to report back.

- **The same thread and key always name the same run.** A start call that is repeated starts nothing new.
- **A graph with a step nothing can do yet is refused at the start**, not at that step. Today that is a step done by an existing thread or by another graph, and every command except a check.
- **A thread finishes only its own step.** The run and ticket come from the thread's labels, which only the daemon sets, and the record must agree once it knows the thread.
- **Only the thread that started a run can stop it.** That thread, and the threads doing its steps, can look at it.
- **After a daemon start, `recover` carries on every run that has not ended.** A run that ended within the last day is closed again, in case the daemon stopped before it finished closing. Damaged runs are reported, not passed over.
- **Before a shutdown, `close` stops the ports watching.** A thread that closes because the daemon is stopping is not a failed step.

## The record on disk

```
$PASEO_HOME/runs/<runId>/run.json      written once when the run starts
$PASEO_HOME/runs/<runId>/moves.jsonl   one line per move, flushed before the move takes effect
$PASEO_HOME/runs/<runId>/steps/<place>/<attempt>/   files a step leaves behind
```

- Moves are numbered from 1 with no gaps. A gap, a bad line in the middle or an unknown format is reported as damage and stops that run only.
- A last line with no end was cut short by a crash and is dropped on the next append. The move it held was never acknowledged, so nothing acted on it. A last line that has its end and still cannot be read is damage: that move may have been acted on.
- A record file or run directory that is a link is refused. A new run never takes over a directory that already holds files.
- The store reads and checks the whole record again before an append whenever the file is not the one it last wrote.
- Open one store per home. The store orders appends inside one process and does not guard against a second daemon on the same home.
- `list()` returns the runs that open and, separately, the runs whose start is damaged or missing. Report the damaged ones to the owner when the driver is wired in. It does not read the moves.
- Removing `moves.jsonl` whole makes a run look new. Nothing detects that yet.
- There is no snapshot file. Reading the list of moves is the only way to learn a run's state.

## The setting

`daemon.graphRuns` in the Host's configuration file. Absent or `false` means off. It is read at startup, has no switch in the app and is not advertised to clients.

- **Remove the key before installing an older daemon.** The daemon's configuration refuses keys it does not know, so a daemon from before this setting may not start with it present. Not tested; check it before the first rollback plan that depends on it.

## Known gaps in the formats

- **Expected files.** A run, or a step done by a graph, cannot yet carry the files it plans to change, and a step cannot yet supply that list to a later one. The save check for it is therefore missing. Add the field with the locks, which are its first reader.
- **A step done by a graph names the graph without a version.** Which version an inner run uses is not decided. Settle it before graphs inside graphs are built.
- **A For each entry is bound by name only.** No structured field reads it yet, so the save checks have nothing to verify.

## Decisions

Owner-confirmed on 2026-12-23 unless marked otherwise.

- **The record is a new daemon store**, not part of Factory's project file. Factory becomes a customer of the engine. The release executor moves onto it last.
- **One Home Host per repository** owns every issue from claim to merge. Other machines are Nodes. A run never moves between machines. The locking must still allow more Hosts later: see [Locks](#locks).
- **The engine starts threads only through delegation.** It does not place work on accounts or machines itself. Worker limits and account spread stay where they are.
- **Beyond the three shapes**, the format includes named values a step gives to later steps, For each, retrying one command step, best of several, and stopping the other sides early. Steps placed on other machines and runs started by outside events are not included.
- **A change to an existing test** in Factory work goes to an independent reviewer on another account. You are asked only when that review cannot run.
- **Cleanup is on from the start at 24 hours.** This replaces the rule in [Factory follow-on updates](factory-future-updates.md). Change that document in the same commit as the behavior.
- **Before run rows exist, a thread must start every run**, and the run's questions reach you through that thread.
- **Vorteo's own delivery becomes a graph with Builds as its judge**, in stages: unchanged at first, then the waits, then the merge through Lean's merge gate, and the install request last. Each stage must match Builds' evidence on real deliveries before the old path is retired.
- **Release jobs split as follows**: preparing a release is a step, the check that `main` did not move is a guard, writing release records and publishing tags are built-in action steps, and adding to the release list stays Factory bookkeeping.

Provisional, not yet confirmed by the owner:

- A command step may retry by itself only when it is a check, an action or a wait. A command that changes files never retries.
- The built-in Merge action calls Lean's merge gate. It does not add a third way to merge.

## Locks

Provisional design. The Lean Factory claim becomes the engine's lock between machines. Seven rules keep it ready for more Hosts:

1. A claim is keyed by a work item, not an issue number.
2. The engine takes, renews and releases the claim. A graph cannot skip it.
3. Every effect outside the machine, such as a push, a merge or a comment, is tied to the claim. A push goes out in one atomic Git push together with the claim ref, the way Lean's `compareAndSwapWork` does it today, so a Host that lost the claim cannot land it. Checking the holder and then acting is not enough: the claim can change between the two. An effect that cannot share a Git push, such as a comment or an API merge, checks the holder first and must be safe to repeat.
4. Taking over an expired claim starts a new run from the pushed commit. It never resumes another machine's run.
5. One-at-a-time jobs such as merge and release are claims by name.
6. The check for two pieces of work touching the same files sits behind an interface, so it can later read other Hosts' plans.
7. Limits that concern one machine stay in delegation.

Build this by lifting the take, renew, release and takeover logic out of `factory/lean/machines/claims.ts` into a part both Lean and the engine use. Do not write a second claim beside it. Lean's claim is tied to an issue number and its work branch in three places that need generalizing: the ref name, the signed payload and `prepare`. A run that loses its claim closes its open steps and ends. It never carries on without the claim.

## Differences from the Threads and Graphs specification

The specification this work started from is a reference, not a contract. These are the places the engine departs from it on purpose:

- The record lives in its own store. The specification suggested generalizing Factory's release record.
- Runs do not cross machines, and no step is placed on another machine.
- For each, `stopOthers`, named values and command retries are additions.
- A place is a path of positions. The specification names steps.
- Merge reuses Lean's merge gate.
- After a restart, a start that was never made is started again under the same ticket. The specification uses the next attempt, which leaves the first ticket open with nothing to close it.

## Build order

Planned. Estimates are the author's, not measured.

| Milestone | Result                                                             | Estimate    |
| --------- | ------------------------------------------------------------------ | ----------- |
| 0         | Record, formats, save checks and engine core. Source only          | 5–8 hours   |
| 1         | One real step runs end to end, started from a thread               | 15–25 hours |
| 2         | Locks: the claim as the engine's lock, with fenced outside effects | 12–18 hours |
| 3         | A whole saved graph runs, including questions, Stop and Pause      | 50–70 hours |
| 4         | Cleanup at 24 hours                                                | 6–10 hours  |
| 5         | Factory's issue path on graphs in practice mode                    | 40–60 hours |
| 6         | Factory's issue path live on graphs                                | 20–30 hours |
| 7         | Vorteo's delivery graph                                            | 30–45 hours |
| 8         | Releases on the engine                                             | 40–60 hours |

Not planned yet: goals, graphs inside graphs, agents starting runs, the board and the graph editor.

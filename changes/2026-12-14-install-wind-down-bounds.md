### Fixes

- A turn that does not end after an installation stops it no longer wedges the stop. Turns are stopped in parallel through the owner's Stop path, which cancels by force after a bounded wait, and one agent's failure does not keep the others running.
- An installation never waits without end for stopped work. If the target still reports work three minutes after the stop time, the installation fails, releases the hold on new messages and restarts nothing.
- The ten minutes count from the moment the daemon accepts the hold. A hold that keeps failing no longer uses up the agents' time before any of them was told.
- The daemon stops a turn only after it was told and at least one minute later, so the stop request cannot serve as a general interrupt.
- A turn a provider begins on its own during the hold is told and gets its continuation, instead of being stopped with neither.
- A stopped agent with other queued work gets its continuation at the front of the queue. The timeline no longer promises a resume for a paused queue, and the continuation no longer claims the Host restarted.
- The notice words short times correctly and states the time left afresh on each delivery attempt.
- Known limitation: the wait is measured in wall-clock time, so a computer that sleeps through it gives agents less time awake than stated.

## Maintenance review

Bounded the installation wind-down on both sides: parallel, forced stops in the daemon with a per-turn notice floor, preparation keyed by turn, and a three-minute settle grace in the coordinator after which the job fails and releases its hold rather than restarting over work whose continuation it cannot confirm. The hold clock now starts at the daemon's acceptance. Cases cover a turn that never settles, a turn begun during the hold, a late hold acknowledgement and the bounded wait, with a controlled clock in the daemon cases. The installation reference and the protocol compatibility guide describe it; the customizations inventory is unchanged. README overview and onboarding are unchanged.

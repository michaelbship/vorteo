### Improvements

- An installation no longer waits for current turns without limit. A source update, which release and source upgrades use, and a Lab update's Host restart wait ten minutes from the moment they hold new messages, then stop the turns still running and proceed.
- When the hold begins, every agent with a running turn is told once that an installation is waiting, to finish as soon as possible and leave its work resumable, and the time at which its turn is stopped. Idle agents are told nothing and no turn is started.
- A stopped turn resumes through a queued continuation saying it was stopped for an installation, placed at the front when the agent already had queued work. A queue the owner paused stays paused.
- The Host's status shows "Agents have until" the stop time while the installation waits.
- The ten-minute deadline replaces `restartHoldDeadlineMinutes` and the `ask` or `auto` choice of `restartHoldAfterDeadline` for these holds. Both settings stay and still govern plain restarts.
- Known limitation: the first installation after this ships still runs the previous wait, because the Host daemon that holds turns during an upgrade is the release being replaced. It applies from the next installation on, and only to daemons that advertise `restartDrainStop`.
- Known limitation: a Host update that is already dispatched keeps its phase deadlines; this deadline covers the wait for turns.

## Maintenance review

Added the installation wind-down: an optional stop time on the daemon's restart hold, a `stop-drain` request the daemon accepts only for the hold it keeps and only after the announced time, the coordinator's fixed ten-minute deadline for installation holds kept in its private hold record, and the reply-only stop time the interface shows. Audited every path that starts work during a hold (messages, queued messages, schedules and heartbeats, agent prompts, finish notifications, Factory dispatch, stall reviews, wake conditions and goals) and found each one honours it. Cases cover the notice going once to running agents only with the stop refused before its time, and the coordinator stopping turns at ten minutes across a coordinator restart and then restarting. The installation reference and the protocol compatibility guide describe it; the customizations inventory is unchanged. README overview and onboarding are unchanged.

### Features

- A schedule that starts a new thread now starts it on the first eligible account in the saved order when its usual account is at its limit. The new thread's journal records the reason before its first turn. Governed team schedules keep their own recovery policy.

## Maintenance review

A closed thread with a saved stop loads at most once for that stop, even when the move is then refused; a focused Host test covers it.

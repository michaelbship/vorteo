### Fixes

- A held thread, one brought in from outside Vorteo, can see which computers are available and can end its own Computer Use session. It still cannot control a computer until you lift the hold.

## Maintenance review

`HELD_TOOL_CLASSES` in `paseo-tools.ts` was missing the three Computer Use tools, so all three were refused by default and the classification test in `access-ceiling/admit.test.ts` failed. `computer_targets` is now `read` because it only lists targets, `computer_stop` is `self` because the broker refuses to stop another thread's session, and `computer_call` is `acting`, which keeps it refused. No wire change. README is unchanged.

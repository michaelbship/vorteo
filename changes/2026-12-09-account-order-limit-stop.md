### Features

- A thread that stops at a usage limit can continue on the next eligible account in the saved order instead of waiting for the reset. The move happens after the stop is saved and the turn has ended, the thread records the reason before the new account's first reply, and exactly one continuation is sent.

## Maintenance review

The account-order inventory records the usage-limit entry point. Governed and new-thread schedules, and re-checking schedules already held on closed threads, remain separate work.
